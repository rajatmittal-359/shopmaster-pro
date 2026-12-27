/**
 * Money that is owed and could not go out at once is written down, on the
 * order or on its lines, and the two-hourly job sends both (27 Dec 2026).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { id, line, realOrder } from './helpers/realOrder.mjs';

const require = createRequire(import.meta.url);
const Order = require('../models/Order');
const inventory = require('../controllers/inventoryController');
const refunds = require('../utils/refund');
const notifier = require('../utils/notify');
const rq = require('../utils/refundQueue');
const { cancelOrderFor } = require('../utils/cancelOrder');
const { settleRtoBack } = require('../utils/courierEvents');

const A = id();
const B = id();
const broke = { error: { description: 'Your account does not have enough balance to carry out the refund operation.' } };
const tick = () => new Promise((r) => setTimeout(r, 5));
let refund;

beforeEach(() => {
  refund = vi.spyOn(refunds, 'refundPayment').mockResolvedValue({ id: 'rfnd_TEST' });
  vi.spyOn(inventory, 'applyInventoryChange').mockResolvedValue({});
  vi.spyOn(notifier, 'notify').mockResolvedValue(null);
  vi.spyOn(notifier, 'notifyAdmins').mockResolvedValue([]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  await tick();
  vi.restoreAllMocks();
});
const cancelLine = (order, i) => cancelOrderFor(order, { by: 'customer', actorId: id(), itemId: order.items[i]._id });

describe('one item cancelled by the customer', () => {
  it('that is the only one left is the whole order: delivery goes back too', async () => {
    const order = realOrder({ items: [line(A, 500)], shippingCharges: 60 });
    const res = await cancelLine(order, 0);
    expect(res).toMatchObject({ ok: true, refundAmount: 560 });
    expect(refund).toHaveBeenCalledWith('pay_TEST', 560, expect.any(String));
    expect(order).toMatchObject({ status: 'cancelled', cancelledBy: 'customer', paymentStatus: 'refunded' });
  });

  it('leaves the rest of the order standing, and the last item then gives back exactly the rest', async () => {
    const order = realOrder({ items: [line(A, 500, 1, { discountAmount: 50 }), line(A, 300, 1, { discountAmount: 30 })], shippingCharges: 60 });
    await cancelLine(order, 0);
    expect(refund).toHaveBeenLastCalledWith('pay_TEST', 450, expect.any(String));
    expect(order).toMatchObject({ status: 'pending', cancelledBy: null, totalAmount: 330 });
    await cancelLine(order, 1);
    expect(refund).toHaveBeenLastCalledWith('pay_TEST', 330, expect.any(String));
    expect(order.status).toBe('cancelled');
  });

  it('whose refund cannot be raised is owed on that line, said so, and the admin is told', async () => {
    refund.mockRejectedValue(broke);
    const order = realOrder({ items: [line(A, 500), line(A, 300)] });
    const res = await cancelLine(order, 0);
    expect(res).toMatchObject({ ok: true, refundQueued: true });
    expect(res.message).toMatch(/queued/);
    expect(order.items[0]).toMatchObject({ status: 'cancelled', refundStatus: 'queued', refundAmount: 500 });
    expect(order.refundStatus).toBeNull();
    await tick();
    expect(notifier.notifyAdmins).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/Refund queued.*₹500/), body: expect.stringMatching(/goes by itself.*do not also refund it from the Razorpay dashboard/i) }));
  });

  it('tells the shop, which used to go on packing it', async () => {
    const order = realOrder({ items: [line(A, 500), line(A, 300)] });
    await cancelLine(order, 0);
    await tick();
    expect(notifier.notify).toHaveBeenCalledWith(expect.objectContaining({ role: 'seller', userId: String(A) }));
  });

  it('is refused for a line already cancelled or already gone', async () => {
    const order = realOrder({ items: [line(A, 500), line(B, 300)], parcels: [{ sellerId: A, status: 'shipped' }, { sellerId: B, status: 'pending' }] });
    expect((await cancelLine(order, 0)).ok).toBe(false);
    await cancelLine(order, 1);
    expect((await cancelLine(order, 1)).ok).toBe(false);
    expect(refund).toHaveBeenCalledTimes(1);
  });
});

describe('the two-hourly job', () => {
  it('sends what is owed on lines as well as on the order', async () => {
    refund.mockRejectedValue(broke);
    const order = realOrder({ items: [line(A, 500), line(B, 300)] });
    await cancelLine(order, 0);
    await cancelLine(order, 1);
    const find = vi.spyOn(Order, 'find').mockResolvedValue([order]);
    refund.mockReset().mockResolvedValueOnce({ id: 'rfnd_1' }).mockResolvedValueOnce({ id: 'rfnd_2' });
    expect(await rq.retryQueued()).toMatchObject({ queued: 1, raised: 2, waiting: 0, failed: 0 });
    expect(JSON.stringify(find.mock.calls[0][0])).toMatch(/items\.refundStatus/);
    expect(refund.mock.calls.map((c) => c[1]).sort()).toEqual([300, 500]);
    expect(order.items[0]).toMatchObject({ refundStatus: 'processing' });
    expect(order.refundStatus).toBe('processing');
  });

  it('two shops\' parcels coming back while the balance is short are both owed', async () => {
    refund.mockRejectedValue(broke);
    const order = realOrder({
      items: [line(A, 500), line(B, 300), line(id(), 200)],
      parcels: undefined,
    });
    order.fulfilments[0].status = 'returned';
    order.fulfilments[1].status = 'returned';
    await settleRtoBack(order, order.fulfilments[0]);
    await settleRtoBack(order, order.fulfilments[1]);
    const owed = order.items.filter((i) => i.refundStatus === 'queued').reduce((n, i) => n + i.refundAmount, 0);
    expect(owed).toBe(800);
  });
});
