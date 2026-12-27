/**
 * What goes back to a customer, and what goes back on the shelf
 * (27 Dec 2026, after every refund road was read side by side).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { id, line, realOrder } from './helpers/realOrder.mjs';

const require = createRequire(import.meta.url);
const Order = require('../models/Order');
const Product = require('../models/Product');
const inventory = require('../controllers/inventoryController');
const refunds = require('../utils/refund');
const notifier = require('../utils/notify');
const { cancelOrderFor, cancellableItemIds, canCancelOrder } = require('../utils/cancelOrder');
const { receiveReturn } = require('../utils/settleReturn');
const { settleRtoBack } = require('../utils/courierEvents');

const tick = () => new Promise((r) => setTimeout(r, 5));
const A = id();
const B = id();
let refund;
let stock;
let told;

beforeEach(() => {
  refund = vi.spyOn(refunds, 'refundPayment').mockResolvedValue({ id: 'rfnd_TEST' });
  stock = vi.spyOn(inventory, 'applyInventoryChange').mockResolvedValue({});
  told = vi.spyOn(notifier, 'notify').mockResolvedValue(null);
  vi.spyOn(notifier, 'notifyAdmins').mockResolvedValue([]);
});
// The messages go out after the reply: let them finish on the stand-ins.
afterEach(async () => {
  await tick();
  vi.restoreAllMocks();
});

const cancel = (order, more = {}) => cancelOrderFor(order, { by: 'customer', actorId: id(), reason: 'changed my mind', ...more });

describe('a whole-order cancel when one shop has already delivered', () => {
  const split = (more = {}) => realOrder({
    items: [line(A, 2000), line(B, 500)],
    shippingCharges: 100,
    parcels: [{ sellerId: A, status: 'delivered', deliveredAt: new Date() }, { sellerId: B, status: 'pending' }],
    ...more,
  });

  it('refunds and restocks only the part that has not left', async () => {
    const order = split();
    const res = await cancel(order);
    expect(res.ok).toBe(true);
    expect(refund).toHaveBeenCalledWith('pay_TEST', 500, expect.any(String));
    expect(stock).toHaveBeenCalledTimes(1);
    expect(order.items.map((i) => i.status)).toEqual(['active', 'cancelled']);
    expect(order.status).toBe('delivered');
    expect(order.paymentStatus).toBe('paid');
  });

  it('offers one-at-a-time cancel only on lines still with their shop', () => {
    const order = split();
    expect(cancellableItemIds(order)).toEqual([String(order.items[1]._id)]);
    expect(canCancelOrder(order)).toBe(true);
  });

  it('counts the cash of the delivered part as collected on a COD order', async () => {
    const order = split({ paymentMethod: 'cod', paymentStatus: 'pending', razorpayPaymentId: null });
    await cancel(order);
    expect(refund).not.toHaveBeenCalled();
    expect(order.paymentStatus).toBe('paid');
  });
});

describe('the amount', () => {
  it('the last part of an order gives back what is left, delivery included, never the whole again', async () => {
    const order = realOrder({ items: [line(A, 1000), line(B, 1000)], shippingCharges: 100 });
    await cancelOrderFor(order, { by: 'seller', actorId: A, sellerId: A, reason: 'out of stock' });
    expect(refund).toHaveBeenLastCalledWith('pay_TEST', 1000, expect.any(String));
    await cancel(order);
    expect(refund).toHaveBeenLastCalledWith('pay_TEST', 1100, expect.any(String));
    expect(order.paymentStatus).toBe('refunded');
  });

  it('a part paid for with a coupon gives back what was paid, not the price', async () => {
    const order = realOrder({ items: [line(A, 500, 1, { discountAmount: 100 }), line(B, 500, 1, { discountAmount: 100 })], shippingCharges: 60 });
    await cancelOrderFor(order, { by: 'seller', actorId: A, sellerId: A, reason: 'out of stock' });
    expect(refund).toHaveBeenLastCalledWith('pay_TEST', 400, expect.any(String));
  });

  it('a return of one shop\'s part follows the coupon too', async () => {
    const order = realOrder({
      items: [line(A, 500, 1, { discountAmount: 100 }), line(B, 500)],
      parcels: [{ sellerId: A, status: 'delivered', deliveredAt: new Date(), returnStage: 'requested' }, { sellerId: B, status: 'delivered', deliveredAt: new Date() }],
    });
    await receiveReturn(order, { by: 'seller', actorId: A, sellerId: A });
    expect(refund).toHaveBeenCalledWith('pay_TEST', 400, expect.any(String));
  });

  it('a partial refund is written on its own lines, so two of them cannot hide each other', async () => {
    const order = realOrder({ items: [line(A, 700), line(B, 300)] });
    await cancelOrderFor(order, { by: 'seller', actorId: A, sellerId: A, reason: 'out of stock' });
    expect(order.items[0]).toMatchObject({ refundId: 'rfnd_TEST', refundStatus: 'processing', refundAmount: 700 });
    expect(order.items[1].refundId).toBeNull();
  });
});

describe('stock', () => {
  it('cancelling an online order nobody paid for releases the hold and adds nothing', async () => {
    vi.spyOn(Order, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
    const release = vi.spyOn(Product, 'updateOne').mockResolvedValue({});
    const order = realOrder({ items: [line(A, 500)], paymentStatus: 'pending', razorpayPaymentId: null, reservationStatus: 'held' });
    await cancel(order);
    expect(stock).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(expect.anything(), { $inc: { reserved: -1 } }, expect.anything());
    expect(order.status).toBe('cancelled');
  });

  it('nor when the hold had already lapsed', async () => {
    const order = realOrder({ items: [line(A, 500)], paymentStatus: 'pending', razorpayPaymentId: null, reservationStatus: 'released' });
    await cancel(order);
    expect(stock).not.toHaveBeenCalled();
  });

  it('a paid order gives its stock back even when the hold had lapsed before the payment came', async () => {
    const order = realOrder({ items: [line(A, 500)], reservationStatus: 'released' });
    await cancel(order);
    expect(stock).toHaveBeenCalledTimes(1);
  });

  it('a product that cannot be restocked does not undo a cancel whose refund has gone', async () => {
    stock.mockRejectedValue(new Error('Product not found for inventory update'));
    const order = realOrder({ items: [line(A, 500)] });
    const res = await cancel(order);
    expect(res.ok).toBe(true);
    expect(order.save).toHaveBeenCalled();
    expect(order.status).toBe('cancelled');
    await tick();
    expect(notifier.notifyAdmins).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/stock/i) }));
  });
});

describe('a parcel that came back undelivered', () => {
  for (const paymentMethod of ['razorpay', 'cod']) {
    it(`is recorded, ${paymentMethod}`, async () => {
      const order = realOrder({
        items: [line(A, 1000)],
        shippingCharges: 80,
        paymentMethod,
        paymentStatus: paymentMethod === 'cod' ? 'pending' : 'paid',
        parcels: [{ sellerId: A, status: 'returned', returnedAt: new Date() }],
      });
      await settleRtoBack(order, order.fulfilments[0]);
      expect(order.cancelledBy).toBe('platform');
      if (paymentMethod === 'cod') expect(refund).not.toHaveBeenCalled();
      else expect(refund).toHaveBeenCalledWith('pay_TEST', 1080, expect.any(String));
    });
  }
});

describe('an admin cancel', () => {
  it('is told to every shop on the order, as the dialog promises', async () => {
    const order = realOrder({ items: [line(A, 500), line(B, 300)] });
    await cancelOrderFor(order, { by: 'admin', actorId: id(), reason: 'cannot be fulfilled' });
    await tick();
    const shops = told.mock.calls.map(([n]) => n).filter((n) => n.role === 'seller').map((n) => String(n.userId)).sort();
    expect(shops).toEqual([String(A), String(B)].sort());
  });
});
