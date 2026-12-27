/**
 * An order nobody sends: reminded, warned, and in the end cancelled by itself.
 *
 * WHY (27 Dec 2026)
 *   A customer waited sixteen days for a parcel the shop had never seen. Every
 *   marketplace asked about this cancels an unsent order by itself after a set
 *   number of days; ours told nobody. The days are counted from the date the
 *   parcel itself was promised, so a made-to-order piece is treated fairly.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { id, line, realOrder } from './helpers/realOrder.mjs';

const require = createRequire(import.meta.url);
const Order = require('../models/Order');
const Seller = require('../models/Seller');
const Notification = require('../models/Notification');
const notifier = require('../utils/notify');
const inventory = require('../controllers/inventoryController');
const refunds = require('../utils/refund');
const rules = require('../config/sellerRules');
const shipped = rules.cancelLateAfterDays;
const { nextStep, lateOrdersFilter, daysLate } = require('../utils/lateDispatch');
const { computePerformance } = require('../utils/performance');
const { JOBS } = require('../controllers/jobsController');
const { runLateOrders } = require('../jobs/lateOrders');

const SHOP = id();
const OTHER = id();
const DUE = new Date('2026-12-10T12:00:00Z');
const at = (days) => new Date(DUE.getTime() + days * 86400000);
let order;
let bells;
let unread;
let reach;

const make = (parcel = {}, more = {}, items = [line(SHOP, 500)]) => {
  order = realOrder({ items, parcels: [{ sellerId: SHOP, status: 'pending', dispatchBy: DUE, ...parcel }, ...(items.length > 1 ? [{ sellerId: OTHER, status: 'pending', dispatchBy: at(30) }] : [])], paymentMethod: 'cod', paymentStatus: 'pending', razorpayPaymentId: null, orderNumber: 'SMP-1', createdAt: at(-2), ...more });
  return order;
};
const run = (day) => runLateOrders({ now: at(day) });
const heard = (role) => bells.filter((b) => b.role === role);

beforeEach(() => {
  bells = [];
  unread = false;
  rules.cancelLateAfterDays = 7;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reach = true;
  vi.spyOn(notifier, 'notify').mockImplementation(async (n) => { bells.push(n); return { inApp: reach, pushed: false, mailed: false }; });
  vi.spyOn(Order, 'findById').mockImplementation(async () => order);
  vi.spyOn(notifier, 'notifyAdmins').mockImplementation(async (n) => { bells.push({ ...n, role: 'admin' }); return []; });
  vi.spyOn(inventory, 'applyInventoryChange').mockResolvedValue({});
  vi.spyOn(refunds, 'refundPayment').mockResolvedValue({ id: 'rfnd_1', status: 'processed' });
  vi.spyOn(Seller, 'find').mockReturnValue({ select: () => ({ lean: async () => [{ userId: SHOP, businessName: 'Test shop', pickupAddress: { phone: '9000000000' } }] }) });
  vi.spyOn(Notification, 'exists').mockImplementation(async () => (unread ? { _id: 1 } : null));
  vi.spyOn(Order, 'find').mockImplementation(() => ({ sort: () => ({ limit: async () => [order] }) }));
  // The mark on the parcel: lands once.
  vi.spyOn(Order, 'updateOne').mockImplementation(async (f, u) => {
    const [path] = Object.keys(u.$set);
    const key = path.split('.').pop();
    const { sellerId, [`lateNotices.${key}`]: was } = f.fulfilments.$elemMatch;
    const p = order.fulfilments.find((x) => String(x.sellerId) === String(sellerId));
    if (String(p.lateNotices?.[key] || null) !== String(was)) return { modifiedCount: 0 };
    p.set(`lateNotices.${key}`, u.$set[path]);
    return { modifiedCount: 1 };
  });
});
it('ships switched off: no order is cancelled by itself until the admin sets the days', () => {
  expect(shipped).toBe(0);
  const Settings = require('../models/PlatformSettings');
  expect(new Settings().rules.cancelLateAfterDays).toBe(0);
});

afterEach(async () => { await new Promise((r) => setImmediate(r)); vi.restoreAllMocks(); rules.cancelLateAfterDays = 7; });
const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));

describe('the days', () => {
  it('one day before: only the shop is reminded, with the right word for the day', async () => {
    make();
    await run(-1.2);
    expect(bells.map((b) => b.role)).toEqual(['seller']);
    expect(bells[0].title).toMatch(/tomorrow/);
    bells = [];
    make();
    await run(-0.2);
    expect(bells[0].title).toMatch(/today/);
  });

  it('the date has passed: shop, customer and admin, and the customer reads what they can do', async () => {
    make();
    await run(0.1);
    expect(bells.map((b) => b.role).sort()).toEqual(['admin', 'customer', 'seller']);
    expect(heard('customer')[0].mail.text).toMatch(/wait/i);
    expect(heard('customer')[0].mail.text).toMatch(/cancel/i);
    expect(heard('admin')[0].body).toMatch(/9000000000/);
  });

  it('every message goes once, however often the job runs', async () => {
    make();
    await run(0.1);
    await run(0.2);
    await run(1.2);
    expect(bells).toHaveLength(3);
  });

  it('three days before the end the shop is told the day the customer was told, and the admin to phone', async () => {
    make();
    await run(0.1);
    expect(heard('customer')[0].mail.text).toMatch(/Thu,? 17 Dec/);
    bells = [];
    await run(3.9);
    expect(bells.map((b) => b.role).sort()).toEqual(['admin', 'seller']);
    expect(heard('seller')[0].body).toMatch(/Thu,? 17 Dec/);
    expect(heard('admin')[0].title).toMatch(/phone/i);
  });

  it('an old order met for the first time: customer and shop read the same day', async () => {
    make({ dispatchBy: at(-9) });
    await run(1);
    await run(2);
    const day = (b) => (b.mail?.text || b.body).match(/\w{3},? \d+ Dec(?=, we cancel| *, it is cancelled)/)?.[0];
    expect(day(heard('customer')[0])).toBeTruthy();
    expect(day(heard('seller').at(-1))).toBe(day(heard('customer')[0]));
  });

  it('that day is theirs to the end: it is cancelled the morning after', async () => {
    make({ lateNotices: { lateAt: at(0.1) } });
    await run(3.9);
    await run(6.7);
    expect(order.status).toBe('pending');
    await run(7.7);
    expect(order.status).toBe('cancelled');
  });

  it('a warning that reached nobody is no warning', async () => {
    make({ lateNotices: { lateAt: at(0.1) } });
    reach = false;
    for (const d of [4, 5, 6, 7, 8, 9]) await run(d);
    expect(order.status).toBe('pending');
    reach = true;
    await run(10);
    await run(11);
    expect(order.status).toBe('pending');
    await run(14);
    expect(order.status).toBe('cancelled');
  });

  it('then it is cancelled by the platform, the customer paid back, the shop not charged', async () => {
    make({ lateNotices: { lateAt: at(0.1), warnedAt: at(4.1), cancelOn: at(7.1) } }, { paymentMethod: 'razorpay', paymentStatus: 'paid', razorpayPaymentId: 'pay_1' });
    expect(await run(7.2)).toMatchObject({ cancelled: 1 });
    await settle();
    expect(order).toMatchObject({ status: 'cancelled', cancelledBy: 'platform' });
    expect(refunds.refundPayment).toHaveBeenCalledTimes(1);
    expect(heard('customer')[0].mail.text).toMatch(/refund/i);
    expect(heard('admin').some((b) => /pause/i.test(b.body))).toBe(true);
  });

  it('never without three clear days of warning, even when the job itself was away', async () => {
    make();
    await run(20);
    expect(order.status).toBe('pending');
    await run(21);
    expect(order.status).toBe('pending');
    await run(22);
    expect(order.status).toBe('pending');
    await run(24.1);
    expect(order.status).toBe('pending');
    await run(25.1);
    expect(order.status).toBe('cancelled');
  });

  it('a dry run says how many and touches nothing', async () => {
    make();
    expect(await runLateOrders({ now: at(0.1), dry: true })).toMatchObject({ late: 1 });
    expect(bells).toEqual([]);
    expect(order.fulfilments[0].lateNotices?.lateAt || null).toBe(null);
  });
});

describe('what it leaves alone', () => {
  const nothing = async (day = 9) => { await run(day); expect(bells).toEqual([]); expect(order.status).not.toBe('cancelled'); };
  const ripe = { lateNotices: { lateAt: at(0.1), warnedAt: at(4.1), cancelOn: at(7.1) } };

  it('an online order nobody paid for', () => { make(ripe, { paymentMethod: 'razorpay' }); return nothing(); });
  it('a parcel a courier is already booked for', () => { make({ ...ripe, status: 'processing', shippingOrderId: 'x', awb: 'A1' }); return nothing(); });
  it('the second parcel of an exchange: the customer has paid and returned one already', () => { make({ ...ripe, status: 'processing', replacementStage: 'due' }); return nothing(); });
  it('a parcel on its way', () => { make({ ...ripe, status: 'shipped' }); return nothing(); });

  it("the other shop's part of the same basket", async () => {
    make(ripe, {}, [line(SHOP, 500), line(OTHER, 300)]);
    await run(7.2);
    expect(order.items.map((i) => i.status)).toEqual(['cancelled', 'active']);
  });

  it('everything, when the admin has set the number to 0: still told, never cancelled', async () => {
    rules.cancelLateAfterDays = 0;
    make({ lateNotices: { lateAt: at(0.1) } });
    await run(4.1);
    expect(heard('seller')[0].body).not.toMatch(/cancelled/);
    await run(30);
    expect(order.status).toBe('pending');
    // Switched on later: they are warned now, with the day, before anything happens.
    rules.cancelLateAfterDays = 7;
    await run(31);
    expect(order.status).toBe('pending');
    expect(heard('seller').at(-1).body).toMatch(/cancelled/);
  });

  it('a parcel that waits because our courier wallet is empty: the admin hears, the shop is not blamed', async () => {
    make({ ...ripe, bookingFailedKind: 'wallet', bookingFailedReason: 'low balance' });
    await run(9);
    expect(order.status).toBe('pending');
    expect(bells.map((b) => b.role)).toEqual(['admin']);
    expect(bells[0].title).toMatch(/our/i);
  });

  it('nor is the customer promised a cancel that will not come, or the shop told off', async () => {
    make({ bookingFailedKind: 'wallet', bookingFailedReason: 'low balance' });
    await run(0.1);
    expect(heard('customer')[0].mail.text).not.toMatch(/we cancel it/);
    expect(heard('customer')[0].mail.text).toMatch(/our side/);
    expect(heard('seller')[0].body).toMatch(/our side/);
  });

  it('one another run is cancelling this very moment: silence, not an alarm', async () => {
    make(ripe);
    vi.spyOn(require('../utils/orderClaim'), 'claim').mockResolvedValue(null);
    expect(await run(9)).toMatchObject({ cancelled: 0, failed: 0 });
    expect(bells).toEqual([]);
  });

  it('one the shop booked while the job was reading: refused, and nobody is bothered', async () => {
    make(ripe);
    const now = realOrder({ items: [line(SHOP, 500)], parcels: [{ sellerId: SHOP, status: 'shipped', awb: 'A', dispatchBy: DUE }], paymentMethod: 'cod', paymentStatus: 'pending' });
    Order.findById.mockResolvedValue(now);
    vi.spyOn(require('../utils/orderClaim'), 'claim').mockResolvedValue(null);
    expect(await run(9)).toMatchObject({ cancelled: 0, failed: 0 });
    expect(bells).toEqual([]);
  });
});

describe('a new order the shop has not opened', () => {
  it('is told to the admin after a day, with the phone number, once', async () => {
    unread = true;
    make({ dispatchBy: at(3) }, { createdAt: at(-2) });
    await run(-0.95);
    await run(-0.9);
    expect(bells).toHaveLength(1);
    expect(bells[0]).toMatchObject({ role: 'admin' });
    expect(bells[0].body).toMatch(/9000000000/);
  });
  it('is not, when they have read it', async () => {
    make({ dispatchBy: at(3) });
    await run(-0.95);
    expect(bells).toEqual([]);
  });
});

it('one order that fails does not stop the rest, and is counted', async () => {
  make();
  notifier.notify.mockRejectedValue(new Error('down'));
  Order.updateOne.mockRejectedValue(new Error('down'));
  expect(await run(0.1)).toMatchObject({ failed: 1 });
});

it('the job answers with numbers only: its caller prints them in public', async () => {
  make();
  const out = await JOBS['late-orders'].run();
  expect(Object.values(out).every((v) => typeof v === 'number')).toBe(true);
});

it('an exchange waiting for its second parcel is not on the late list either', () => {
  make({ replacementStage: 'due', status: 'processing' });
  expect(daysLate(order, order.fulfilments[0], at(5))).toBe(null);
  expect(lateOrdersFilter(at(5)).fulfilments.$elemMatch.replacementStage).toEqual({ $ne: 'due' });
  expect(nextStep(order, order.fulfilments[0], at(9))).toBe(null);
});

it("the shop's own card counts a parcel it never sent as late", () => {
  const o = (f) => ({ createdAt: at(-1), paymentMethod: 'cod', paymentStatus: 'pending', fulfilments: [{ sellerId: SHOP, dispatchBy: DUE, ...f }] });
  const card = (orders) => computePerformance({ orders, sellerId: SHOP, now: at(5) }).lateDispatch.value;
  expect(card([o({ status: 'pending' })])).toBe(100);
  expect(card([o({ status: 'pending' }), o({ status: 'delivered', shippedAt: at(-0.5) })])).toBe(50);
  expect(card([o({ status: 'cancelled', lateNotices: { cancelledAt: at(4) } })])).toBe(100);
  expect(card([o({ status: 'pending', dispatchBy: at(9) })])).toBe(null);
});
