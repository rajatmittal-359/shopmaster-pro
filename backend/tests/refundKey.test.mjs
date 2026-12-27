/**
 * A refund asked for again is still one refund.
 *
 * WHY (27 Dec 2026)
 *   Money can leave and the news of it get lost: Razorpay's answer never
 *   arrives, or the order cannot be saved after it. Both used to end in a
 *   second request. Every refund now carries a key made from what it is for;
 *   Razorpay answers a repeated key with the refund it already made
 *   (docs: X-Refund-Idempotency). The gateway below behaves that way.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { id, line, realOrder } from './helpers/realOrder.mjs';

const require = createRequire(import.meta.url);
const Order = require('../models/Order');
const refunds = require('../utils/refund');
const notifier = require('../utils/notify');
const inventory = require('../controllers/inventoryController');
const { cancelOrderFor } = require('../utils/cancelOrder');
const { receiveReturn } = require('../utils/settleReturn');
const { settleRtoBack, settleMissedReturns } = require('../utils/courierEvents');
const { retryQueued, finishOpen } = require('../utils/refundQueue');

const SHOP = id();
const OTHER = id();
const broke = { statusCode: 400, error: { description: 'Your account does not have enough balance to carry out the refund operation.' } };
let paid;
let answer;
let admins;

const order = (parcel = {}, lines = null) => {
  const items = (lines || [line(SHOP, 500), line(SHOP, 300), line(OTHER, 200)]).map((l) => ({ ...l, _id: id() }));
  return realOrder({ items, shippingCharges: 100, parcels: [{ sellerId: SHOP, status: 'pending', ...parcel }, { sellerId: OTHER, status: 'pending' }] });
};
const total = () => [...paid.values()].reduce((s, r) => s + r.amount, 0);

beforeEach(() => {
  paid = new Map();
  answer = () => null;
  vi.spyOn(refunds, 'refundPayment').mockImplementation(async (_p, amount, key) => {
    const said = answer(amount, key);
    if (said?.before) throw said.before;
    if (!paid.has(key)) paid.set(key, { id: `rfnd_${paid.size + 1}`, amount });
    else if (paid.get(key).amount !== amount) throw { statusCode: 400, error: { description: 'different payload' } };
    if (said?.after) throw said.after;
    return { id: paid.get(key).id };
  });
  vi.spyOn(refunds, 'findRefund').mockImplementation(async (_p, k) => (paid.has(k) ? { id: paid.get(k).id, status: 'processed' } : null));
  vi.spyOn(notifier, 'notify').mockResolvedValue({});
  admins = vi.spyOn(notifier, 'notifyAdmins').mockResolvedValue([]);
  vi.spyOn(inventory, 'applyInventoryChange').mockResolvedValue({});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => { await new Promise((r) => setImmediate(r)); vi.restoreAllMocks(); });

const retry = async (o) => { vi.spyOn(Order, 'find').mockResolvedValue([o]); return retryQueued(); };

describe('Razorpay took the money but its answer never came', () => {
  const lost = () => { answer = () => ({ after: new TypeError('no response') }); };

  it('two items of a basket: the retry finds the one refund', async () => {
    const o = order();
    lost();
    expect((await cancelOrderFor(o, { by: 'admin', actorId: id(), sellerId: SHOP, reason: 'x' })).refundQueued).toBe(true);
    answer = () => null;
    expect((await retry(o)).raised).toBe(1);
    expect(total()).toBe(800);
    expect(o.items.filter((i) => i.refundStatus === 'completed')).toHaveLength(2);
  });

  it('the whole order', async () => {
    const o = order();
    lost();
    await cancelOrderFor(o, { by: 'customer', actorId: id() });
    answer = () => null;
    await retry(o);
    expect(total()).toBe(1100);
  });

  it('a seller cancelling their part goes through, owed, instead of being told nothing happened', async () => {
    const o = order();
    lost();
    expect(await cancelOrderFor(o, { by: 'seller', actorId: SHOP, sellerId: SHOP, reason: 'x' })).toMatchObject({ ok: true, refundQueued: true });
  });

  it('a retry that is itself unanswered keeps its key', async () => {
    const o = order();
    answer = () => ({ before: broke });
    await cancelOrderFor(o, { by: 'customer', actorId: id() });
    lost();
    await retry(o);
    answer = () => null;
    await retry(o);
    expect(total()).toBe(1100);
  });
});

it('the order could not be saved after the refund: pressing again pays nothing more, and the admin is told', async () => {
  const o = order();
  const copy = structuredClone(JSON.parse(JSON.stringify(o)));
  o.save = vi.fn(async () => { throw new Error('validation'); });
  await expect(cancelOrderFor(o, { by: 'admin', actorId: id(), sellerId: SHOP, reason: 'x' })).rejects.toThrow('validation');
  await new Promise((r) => setImmediate(r));
  expect(admins.mock.calls.some(([m]) => /not written/i.test(m.title))).toBe(true);
  const again = Object.assign(order(), {});
  again._id = o._id;
  copy.items.forEach((c, i) => { again.items[i]._id = c._id; });
  await cancelOrderFor(again, { by: 'admin', actorId: id(), sellerId: SHOP, reason: 'x' });
  expect(total()).toBe(800);
});

it('a clear refusal gets a new key, so an old "no" is never read back', async () => {
  const keys = [];
  answer = (_a, k) => { keys.push(k); return { before: broke }; };
  const o = order();
  await cancelOrderFor(o, { by: 'customer', actorId: id() });
  await retry(o);
  await retry(o);
  expect(new Set(keys).size).toBe(3);
  keys.forEach((k) => expect(k).toMatch(/^[A-Za-z0-9_-]{10,60}$/));
});

describe('one request finished before another is begun', () => {
  it('a no for one part leaves the other part its key', async () => {
    const o = order();
    o.items[0].refundStatus = 'queued'; o.items[0].refundAmount = 500;
    o.items[1].refundStatus = 'queued'; o.items[1].refundAmount = 300;
    const save = o.save;
    answer = (a) => (a === 500 ? { before: broke } : null);
    o.save = vi.fn(async () => { if (paid.size) throw new Error('db'); return save(); });
    await retry(o);
    Object.assign(o.items[1], { refundStatus: 'queued', refundId: null });
    o.save = save;
    await retry(o);
    expect(total()).toBe(300);
  });

  it('a no after silence: Razorpay is asked what it has before a new key is made', async () => {
    const o = order();
    answer = () => ({ after: new TypeError('no response') });
    await cancelOrderFor(o, { by: 'customer', actorId: id() });
    const [key] = [...paid.keys()];
    answer = () => ({ before: { statusCode: 401, error: { description: 'Authentication failed' } } });
    const look = vi.spyOn(refunds, 'findRefund').mockRejectedValueOnce(new Error('also down')).mockImplementation(async (_p, k) => (paid.has(k) ? { id: paid.get(k).id, status: 'processed' } : null));
    await retry(o);
    expect(o.refundStatus).toBe('queued');
    await retry(o);
    expect(look).toHaveBeenCalledWith('pay_TEST', key);
    expect(total()).toBe(1100);
    expect(o.refundStatus).toBe('completed');
  });

  it('one item of a pair whose refund is unconfirmed is not refunded on its own', async () => {
    const o = order();
    const good = o.save;
    o.save = vi.fn(async () => { throw new Error('db'); });
    await cancelOrderFor(o, { by: 'admin', actorId: id(), sellerId: SHOP, reason: 'x' }).catch(() => {});
    const again = order();
    again._id = o._id;
    o.items.forEach((x, i) => { again.items[i]._id = x._id; });
    expect(await cancelOrderFor(again, { by: 'customer', actorId: id(), itemId: again.items[0]._id })).toMatchObject({ ok: false, status: 409 });
    expect(total()).toBe(800);
    // Later the job writes it on the order, and nothing counts it again.
    vi.spyOn(Order, 'findById').mockResolvedValue(again);
    expect(await finishOpen()).toEqual({ written: 1, open: 0 });
    expect(again.items.map((i) => i.refundStatus)).toEqual(['processing', 'processing', null]);
    await cancelOrderFor(again, { by: 'customer', actorId: id() });
    expect(total()).toBe(1100);
    expect(good).toBeTruthy();
  });

  it('a refund Razorpay made and failed counts as a no', async () => {
    const o = order();
    refunds.refundPayment.mockResolvedValue({ id: 'rfnd_f', status: 'failed' });
    expect((await cancelOrderFor(o, { by: 'customer', actorId: id() })).refundQueued).toBe(true);
    refunds.refundPayment.mockResolvedValue({ id: 'rfnd_g', status: 'processed' });
    await retry(o);
    expect(o).toMatchObject({ refundId: 'rfnd_g', refundStatus: 'completed', paymentStatus: 'refunded' });
  });
});

it('two shops decided together after one was already refunded: only the other is paid', async () => {
  const o = order({ status: 'delivered', deliveredAt: new Date(), returnStage: 'picked' });
  await receiveReturn(o, { by: 'seller', actorId: SHOP, sellerId: SHOP });
  expect(total()).toBe(800);
  for (const f of o.fulfilments) Object.assign(f, { status: 'returned', returnStage: 'received', returnResolution: 'refund' });
  await receiveReturn(o, { by: 'admin', actorId: id(), parcels: [...o.fulfilments] });
  expect(total()).toBe(1100);
});

it('an undelivered parcel nobody settled is found and paid back', async () => {
  const o = order({ status: 'returned', returnedAt: new Date(Date.now() - 3600000) });
  vi.spyOn(Order, 'find').mockReturnValue({ limit: async () => [o] });
  expect(await settleMissedReturns()).toEqual({ settled: 1 });
  expect(total()).toBe(800);
});

describe('a return that came back while Razorpay has no balance', () => {
  it('is recorded, the refund queued, and later sent', async () => {
    const o = order({ status: 'delivered', deliveredAt: new Date(), returnStage: 'picked' });
    answer = () => ({ before: broke });
    const r = await receiveReturn(o, { by: 'seller', actorId: SHOP, sellerId: SHOP });
    expect(r).toMatchObject({ ok: true, refundQueued: true });
    expect(o.fulfilments[0].status).toBe('returned');
    answer = () => null;
    await retry(o);
    expect(total()).toBe(800);
  });
});

describe('an item a coupon paid for in full', () => {
  const free = () => order({}, [line(SHOP, 500, 1, { discountAmount: 500 }), line(OTHER, 200)]);
  it('is cancelled without asking Razorpay for nothing', async () => {
    const o = free();
    const r = await cancelOrderFor(o, { by: 'customer', actorId: id(), itemId: o.items[0]._id });
    expect(r).toMatchObject({ ok: true, refundQueued: false });
    expect(refunds.refundPayment).not.toHaveBeenCalled();
  });
  it('comes back from the courier the same way', async () => {
    const o = free();
    o.fulfilments[0].status = 'returned';
    expect(await settleRtoBack(o, o.fulfilments[0])).toMatchObject({ refunded: 0, queued: false });
    expect(refunds.refundPayment).not.toHaveBeenCalled();
  });
  it('and as a return leaves no refund for the admin to send', async () => {
    const o = free();
    Object.assign(o.fulfilments[0], { status: 'delivered', deliveredAt: new Date(), returnStage: 'picked' });
    expect((await receiveReturn(o, { by: 'seller', actorId: SHOP, sellerId: SHOP })).ok).toBe(true);
    expect(refunds.refundPayment).not.toHaveBeenCalled();
    expect(o.items[0].refundStatus).not.toBe('owed');
  });
});

describe('a request nobody finished', () => {
  const pair = () => order({}, [line(SHOP, 500), line(OTHER, 900)]);
  const written = (o, items, amount, more = {}) => refunds.ledger.add({ orderId: o._id, paymentId: 'pay_TEST', key: 'sm-old', lines: items.map((i) => String(i._id)).sort(), whole: false, amount, state: 'asking', ...more });
  const finish = (o) => { vi.spyOn(Order, 'findById').mockResolvedValue(o); return finishOpen(); };

  it('was written down but never sent: the job only looks, and ends it', async () => {
    const o = pair();
    await written(o, [o.items[0]], 500);
    await finish(o);
    expect(total()).toBe(0);
    expect(o.items[0].refundStatus).toBe(null);
    expect(await refunds.ledger.open(o._id)).toEqual([]);
  });

  it('was finished by somebody else after the job read its list: left alone', async () => {
    const o = pair();
    await written(o, [o.items[0]], 500);
    paid.set('sm-old', { id: 'rfnd_1', amount: 500 });
    const stale = refunds.ledger.stale;
    refunds.ledger.stale = async () => { const l = await stale(); await cancelOrderFor(o, { by: 'customer', actorId: id(), itemId: o.items[0]._id }); return l; };
    await finish(o);
    expect(total()).toBe(500);
  });

  it('stays open when Razorpay cannot be read', async () => {
    const o = pair();
    await written(o, [o.items[0]], 500);
    refunds.findRefund.mockRejectedValue(new Error('down'));
    expect(await finish(o)).toEqual({ written: 0, open: 1 });
    expect(await refunds.ledger.open(o._id)).toHaveLength(1);
  });

  it('is looked for before it is asked again, whatever the row remembers', async () => {
    const o = pair();
    answer = () => ({ after: new TypeError('no response') });
    const set = refunds.ledger.set;
    refunds.ledger.set = async () => { throw new Error('db'); };
    await cancelOrderFor(o, { by: 'customer', actorId: id(), itemId: o.items[0]._id });
    refunds.ledger.set = set;
    answer = () => ({ before: { statusCode: 401, error: { description: 'Authentication failed' } } });
    await retry(o);
    answer = () => null;
    await retry(o);
    expect(total()).toBe(500);
  });

  it('does not stop the cancel of an item it has nothing to do with', async () => {
    const o = pair();
    answer = () => ({ after: new TypeError('no response') });
    await cancelOrderFor(o, { by: 'customer', actorId: id(), itemId: o.items[0]._id });
    answer = () => null;
    expect((await cancelOrderFor(o, { by: 'customer', actorId: id() })).ok).toBe(true);
    await retry(o);
    expect(total()).toBe(1500);
  });

  it('keeps its parcel in the shop until it is settled', async () => {
    const o = pair();
    await written(o, [o.items[0]], 500);
    expect(await refunds.unsettled(o._id, o.items, SHOP)).toBe(true);
    expect(await refunds.unsettled(o._id, o.items, OTHER)).toBe(false);
  });
});

describe('the delivery charge goes back once, with the last of the money', () => {
  const both = () => { const o = order({}, [line(SHOP, 500), line(OTHER, 900)]); for (const f of o.fulfilments) Object.assign(f, { status: 'delivered', deliveredAt: new Date(), returnStage: 'picked' }); return o; };

  it('two shops returned: the last one closes the payment', async () => {
    const o = both();
    await receiveReturn(o, { by: 'seller', actorId: SHOP, sellerId: SHOP });
    expect(o.paymentStatus).toBe('paid');
    await receiveReturn(o, { by: 'seller', actorId: OTHER, sellerId: OTHER });
    expect(total()).toBe(1500);
    expect(o.paymentStatus).toBe('refunded');
  });

  it('the same when the last one had to wait for balance', async () => {
    const o = both();
    await receiveReturn(o, { by: 'seller', actorId: SHOP, sellerId: SHOP });
    answer = () => ({ before: broke });
    await receiveReturn(o, { by: 'seller', actorId: OTHER, sellerId: OTHER });
    answer = () => null;
    await retry(o);
    expect(total()).toBe(1500);
    expect(o.paymentStatus).toBe('refunded');
  });

  it('is on the list to send by hand for a cash order too', async () => {
    const o = both();
    Object.assign(o, { paymentMethod: 'cod', razorpayPaymentId: null });
    await receiveReturn(o, { by: 'seller', actorId: SHOP, sellerId: SHOP });
    await receiveReturn(o, { by: 'seller', actorId: OTHER, sellerId: OTHER });
    expect(o.items.map((i) => i.refundAmount)).toEqual([500, 1000]);
  });

  it('an item already refunded is closed without asking for it again', async () => {
    const o = order({}, [line(SHOP, 500), line(SHOP, 400)]);
    Object.assign(o.items[0], { refundId: 'rfnd_0', refundStatus: 'processing', refundAmount: 500 });
    await cancelOrderFor(o, { by: 'customer', actorId: id(), itemId: o.items[1]._id });
    expect(total()).toBe(500);
    const r = await cancelOrderFor(o, { by: 'admin', actorId: id(), itemId: o.items[0]._id, reason: 'close' });
    expect(r).toMatchObject({ ok: true, refundQueued: false });
    expect(total()).toBe(500);
  });
});

describe('what goes to Razorpay', () => {
  it('carries the key as the header their docs name, and does not wait for ever', async () => {
    vi.restoreAllMocks();
    const axios = require(require.resolve('axios', { paths: [require.resolve('razorpay')] })).default;
    const create = axios.create;
    let sent;
    axios.create = (config) => { const c = create(config); c.defaults.adapter = async (cfg) => { sent = cfg; return { data: { id: 'rfnd_x' }, status: 200, statusText: 'OK', headers: {}, config: cfg }; }; return c; };
    process.env.RAZORPAY_KEY_ID ||= 'rzp_test_dummy';
    process.env.RAZORPAY_KEY_SECRET ||= 'dummy';
    try {
      expect(await refunds.refundPayment('pay_1', 12.5, 'sm-abcdef123456')).toMatchObject({ id: 'rfnd_x' });
    } finally { axios.create = create; }
    expect(sent.headers['X-Refund-Idempotency']).toBe('sm-abcdef123456');
    expect(JSON.parse(sent.data).amount).toBe(1250);
    expect(sent.timeout).toBeGreaterThan(0);
  });
});
