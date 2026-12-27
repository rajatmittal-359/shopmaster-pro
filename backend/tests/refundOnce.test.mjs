/**
 * Two people cancelling the same order in the same second refund it once.
 *
 * WHY (27 Dec 2026)
 *   The refund is raised first and the order saved after, so two requests that
 *   had both read "not cancelled" each asked Razorpay for the money. A double
 *   tap was enough. The database now decides which one goes on: the claim lands
 *   only for a copy of the order that is still the latest one, and only while
 *   nobody else holds it. The store below runs the real filter (sift).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { id, line, realOrder } from './helpers/realOrder.mjs';

const require = createRequire(import.meta.url);
const siftModule = require('sift');
const sift = siftModule.default || siftModule;
const Order = require('../models/Order');
const orderClaim = require('../utils/orderClaim');
const refunds = require('../utils/refund');
const notifier = require('../utils/notify');
const inventory = require('../controllers/inventoryController');
const { cancelOrderFor } = require('../utils/cancelOrder');
const { receiveReturn } = require('../utils/settleReturn');
const { settleRtoBack } = require('../utils/courierEvents');
const { retryQueued } = require('../utils/refundQueue');

const SHOP = id();
const T0 = new Date('2026-12-27T06:00:00Z');
const kept = {};
let row;
let stored;

const plain = (v) => (v instanceof Date || v === null || typeof v !== 'object' ? v : Array.isArray(v) ? v.map(plain) : v._bsontype === 'ObjectId' ? String(v) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])));

/** Two requests, each holding the copy it read before the other wrote. */
const copies = (parcel = {}, more = {}) => {
  const items = [{ ...line(SHOP, 500), _id: id() }, { ...line(SHOP, 500), _id: id() }];
  const _id = id();
  row = { _id: String(_id), updatedAt: T0, moneyStartedAt: null };
  stored = null;
  return [0, 1].map(() => {
    const o = realOrder({ _id, items, shippingCharges: 100, updatedAt: T0, parcels: [{ sellerId: SHOP, status: 'pending', ...parcel }], ...more });
    const save = o.save;
    o.save = vi.fn(async () => { await save(); row.updatedAt = new Date(row.updatedAt.getTime() + 1); o.updatedAt = row.updatedAt; stored = o; return o; });
    return o;
  });
};

beforeEach(() => {
  Object.assign(kept, { claim: orderClaim.claim, release: orderClaim.release, fresh: orderClaim.fresh, paid: orderClaim.paidMeanwhile, wait: orderClaim.RETRY_MS, update: Order.updateOne, find: Order.find, refund: refunds.refundPayment, notify: notifier.notify, admins: notifier.notifyAdmins, stock: inventory.applyInventoryChange });
  orderClaim.claim = orderClaim.realClaim;
  orderClaim.release = orderClaim.realRelease;
  orderClaim.fresh = async (o) => stored || o;
  orderClaim.RETRY_MS = 10;
  Order.updateOne = vi.fn(async (filter, update) => {
    if (!sift(plain(filter))(row)) return { matchedCount: 0 };
    Object.assign(row, update.$set);
    return { matchedCount: 1 };
  });
  refunds.refundPayment = vi.fn(async () => { await new Promise((r) => setTimeout(r, 5)); return { id: 'rfnd_1' }; });
  notifier.notify = vi.fn(async () => {});
  notifier.notifyAdmins = vi.fn(async () => {});
  inventory.applyInventoryChange = vi.fn(async () => ({}));
});
afterEach(async () => {
  await new Promise((r) => setImmediate(r));
  Object.assign(orderClaim, { claim: kept.claim, release: kept.release, fresh: kept.fresh, paidMeanwhile: kept.paid, RETRY_MS: kept.wait });
  Object.assign(Order, { updateOne: kept.update, find: kept.find });
  refunds.refundPayment = kept.refund;
  Object.assign(notifier, { notify: kept.notify, notifyAdmins: kept.admins });
  inventory.applyInventoryChange = kept.stock;
});

const oneWinner = (done) => {
  expect(done.map((d) => d.ok).sort()).toEqual([false, true]);
  expect(done.find((d) => !d.ok).status).toBe(409);
  expect(refunds.refundPayment).toHaveBeenCalledTimes(1);
  expect(row.moneyStartedAt).toBe(null);
};

describe('two at once', () => {
  it('cancelling the order', async () => {
    const [a, b] = copies();
    oneWinner(await Promise.all([cancelOrderFor(a, { by: 'customer', actorId: id() }), cancelOrderFor(b, { by: 'admin', actorId: id(), reason: 'late' })]));
  });

  it('cancelling two different items: the second reads the order again first', async () => {
    const [a, b] = copies();
    oneWinner(await Promise.all([a, b].map((o, i) => cancelOrderFor(o, { by: 'customer', actorId: id(), itemId: o.items[i]._id }))));
  });

  it('a copy read before the first one finished is refused after it, too', async () => {
    const [a, b] = copies();
    await cancelOrderFor(a, { by: 'customer', actorId: id() });
    expect((await cancelOrderFor(b, { by: 'customer', actorId: id() })).ok).toBe(false);
    expect(refunds.refundPayment).toHaveBeenCalledTimes(1);
  });

  it('receiving a return', async () => {
    const two = copies({ status: 'delivered', deliveredAt: new Date(), returnStage: 'picked' });
    oneWinner(await Promise.all(two.map((o) => receiveReturn(o, { by: 'seller', actorId: SHOP, sellerId: SHOP }))));
  });

  it('a parcel back from the courier, told twice', async () => {
    const two = copies({ status: 'returned', returnedAt: new Date() });
    const done = await Promise.all(two.map((o) => settleRtoBack(o, o.fulfilments[0])));
    expect(refunds.refundPayment).toHaveBeenCalledTimes(1);
    expect(inventory.applyInventoryChange).toHaveBeenCalledTimes(2);
    expect(done.filter((d) => d.already)).toHaveLength(1);
  });

  it('the tracking job holding an old copy it has just saved: the stored order is settled, not the copy', async () => {
    const [webhook, job] = copies({ status: 'returned', returnedAt: new Date() });
    await settleRtoBack(webhook, webhook.fulfilments[0]);
    const settled = stored;
    await job.save();
    stored = settled;
    expect(await settleRtoBack(job, job.fulfilments[0])).toMatchObject({ already: true });
    expect(refunds.refundPayment).toHaveBeenCalledTimes(1);
    expect(inventory.applyInventoryChange).toHaveBeenCalledTimes(2);
  });

  it('the two-hourly job and the retry straight after a payment', async () => {
    const [a, b] = copies({ status: 'cancelled' }, { refundStatus: 'queued', refundAmount: 1100 });
    let turn = 0;
    Order.find = vi.fn(async () => [[a, b][turn++]]);
    await Promise.all([retryQueued(), retryQueued()]);
    expect(refunds.refundPayment).toHaveBeenCalledTimes(1);
  });
});

describe('the hold', () => {
  it('is let go when the refund is refused, and lapses if the server died', async () => {
    const [a, b] = copies();
    refunds.refundPayment = vi.fn(async () => { throw new Error('down'); });
    a.razorpayPaymentId = null;
    expect((await cancelOrderFor(a, { by: 'customer', actorId: id() })).ok).toBe(false);
    expect(row.moneyStartedAt).toBe(null);
    row.moneyStartedAt = new Date(Date.now() - 6 * 60 * 1000);
    expect(await orderClaim.claim(b)).toBeTruthy();
  });

  it('is only let go by the one who has it', async () => {
    const [a] = copies();
    const mine = await orderClaim.claim(a);
    row.moneyStartedAt = new Date(mine.getTime() + 1000);
    await orderClaim.release(a, mine);
    expect(row.moneyStartedAt).not.toBe(null);
  });
});

describe('paid while it was being cancelled', () => {
  it('the money is owed back and the units it took return to the shelf', async () => {
    const [a] = copies({}, { paymentStatus: 'pending', reservationStatus: 'released', razorpayPaymentId: null });
    orderClaim.paidMeanwhile = vi.fn(async () => true);
    const r = await cancelOrderFor(a, { by: 'customer', actorId: id() });
    expect(orderClaim.paidMeanwhile).toHaveBeenCalledWith(a, 1100);
    expect(r).toMatchObject({ ok: true, refundQueued: true });
    expect(inventory.applyInventoryChange).toHaveBeenCalledTimes(2);
  });
});

describe('a return whose money is already on its way', () => {
  it('is not refunded again, nor put on the list to send by hand', async () => {
    const [a] = copies({ status: 'delivered', deliveredAt: new Date(), returnStage: 'picked' }, { paymentStatus: 'refunded', refundStatus: 'processing' });
    expect(await receiveReturn(a, { by: 'admin', actorId: id(), parcels: [a.fulfilments[0]] })).toMatchObject({ ok: false, status: 409 });
    expect(a.items[0].refundStatus).not.toBe('owed');
  });
});

