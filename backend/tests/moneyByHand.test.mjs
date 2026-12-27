/**
 * Money that moves outside Razorpay: cash a shop took at the door, and a refund
 * somebody has to send by hand.
 *
 * WHY (27 Dec 2026)
 *   A shop that carried a cash-on-delivery parcel itself kept the customer's
 *   cash AND was paid the same sale again in its next payout. And a returned
 *   COD order told one person, once, that the money "has to be transferred by
 *   hand" - it was written nowhere, so nobody could see the customer was owed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { id, line, realOrder } from './helpers/realOrder.mjs';

const require = createRequire(import.meta.url);
const Order = require('../models/Order');
const Seller = require('../models/Seller');
const SellerCharge = require('../models/SellerCharge');
const notifier = require('../utils/notify');
const refunds = require('../utils/refund');
const inventory = require('../controllers/inventoryController');
const orderClaim = require('../utils/orderClaim');
const { updateOrderStatus, updateTracking, settleReturn } = require('../controllers/sellerController');
const { markRefundSent, resolveDispute } = require('../controllers/adminController');
const { receiveReturn } = require('../utils/settleReturn');
const { isPayableLine, sellerPayoutStateFor } = require('../utils/payout');
const { applyChargesToPayout } = require('../utils/sellerCharges');
const { payoutBlockedReason } = require('../utils/deliveryTruth');

const SHOP = id();
const kept = {};
let order;
let shop;

const reply = () => ({ code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (fn, body, user = SHOP) => {
  const res = reply();
  await fn({ params: { orderId: String(order._id) }, body, user: { _id: user, id: String(user) } }, res);
  return res;
};
const codOrder = (more = {}) =>
  realOrder({ paymentMethod: 'cod', paymentStatus: 'pending', razorpayPaymentId: null, orderNumber: 'SMP-COD', items: [line(SHOP, 1000, 1, { commissionAmount: 80, sellerEarning: 920 })], shippingCharges: 60, ...more });

beforeEach(() => {
  Object.assign(kept, { byId: Order.findById, one: Order.findOne, seller: Seller.findOne, create: SellerCharge.create, drop: SellerCharge.deleteMany, notify: notifier.notify, admins: notifier.notifyAdmins, refund: refunds.refundPayment, stock: inventory.applyInventoryChange });
  shop = { userId: SHOP, businessName: 'Test shop', isPlatformOwned: false };
  Order.findById = vi.fn(async () => order);
  Order.findOne = vi.fn(async () => order);
  Seller.findOne = vi.fn(() => { const q = Promise.resolve(shop); q.select = () => q; q.lean = () => q; return q; });
  SellerCharge.create = vi.fn(async (x) => x);
  SellerCharge.deleteMany = vi.fn(async () => ({}));
  notifier.notify = vi.fn(async () => {});
  notifier.notifyAdmins = vi.fn(async () => {});
  refunds.refundPayment = vi.fn(async () => ({ id: 'rfnd_1' }));
  inventory.applyInventoryChange = vi.fn(async () => ({}));
});
afterEach(async () => {
  await new Promise((r) => setImmediate(r));
  Object.assign(Order, { findById: kept.byId, findOne: kept.one });
  Seller.findOne = kept.seller;
  Object.assign(SellerCharge, { create: kept.create, deleteMany: kept.drop });
  Object.assign(notifier, { notify: kept.notify, notifyAdmins: kept.admins });
  refunds.refundPayment = kept.refund;
  inventory.applyInventoryChange = kept.stock;
});

it('a cancel that landed while the shop was typing is not undone by its save', async () => {
  const claim = orderClaim.claim;
  orderClaim.claim = async () => null;
  try {
    for (const [fn, body] of [[updateTracking, { courierName: 'DTDC', trackingNumber: 'T9' }], [updateOrderStatus, { status: 'processing' }]]) {
      order = codOrder();
      const res = await call(fn, body);
      expect(res.code).toBe(409);
      expect(order.save).not.toHaveBeenCalled();
      expect(order.fulfilments[0].status).toBe('pending');
    }
  } finally { orderClaim.claim = claim; }
});

// Tied to the web answer, the hold was let go when the shop's phone lost its
// signal - before the save had landed, or never at all.
it('the order is held until the change is saved, whatever happens to the phone, and not while the mail goes out', async () => {
  const { claim, release } = orderClaim;
  const NotifyCustomer = require('../utils/notifyCustomer');
  const User = require('../models/User');
  const [shipped, byId] = [NotifyCustomer.shipped, User.findById];
  const seen = [];
  orderClaim.claim = async () => { seen.push('held'); return new Date(); };
  orderClaim.release = async () => { seen.push('let go'); };
  NotifyCustomer.shipped = async () => { seen.push('told'); };
  User.findById = async () => ({ name: 'Test', email: 'c@test.local' });
  try {
    for (const [fn, body, after] of [[updateTracking, { courierName: 'DTDC', trackingNumber: 'T9' }, ['told']], [updateOrderStatus, { status: 'delivered' }, []]]) {
      seen.length = 0;
      order = codOrder();
      const save = order.save;
      order.save = async () => { await new Promise((r) => setTimeout(r, 5)); seen.push('saved'); return save.call(order); };
      const gone = { ...reply(), destroyed: true, once() {} };
      await fn({ params: { orderId: String(order._id) }, body, user: { _id: SHOP, id: String(SHOP) } }, gone);
      expect(seen).toEqual(['held', 'saved', 'let go', ...after]);
    }
  } finally {
    Object.assign(orderClaim, { claim, release });
    NotifyCustomer.shipped = shipped;
    User.findById = byId;
  }
});

it.each(['cancelled', 'returned'])('a tracking number is refused on a parcel already %s', async (status) => {
  order = codOrder();
  order.fulfilments[0].status = status;
  const res = await call(updateTracking, { courierName: 'DTDC', trackingNumber: 'T9' });
  expect(res.code).toBe(400);
  expect(order.save).not.toHaveBeenCalled();
  expect(order.fulfilments[0].awb).toBeFalsy();
});

describe('"I delivered this myself"', () => {
  it('works from the state the button is shown in', async () => {
    order = codOrder();
    expect((await call(updateOrderStatus, { status: 'delivered' })).code).toBe(200);
    expect(order.fulfilments[0]).toMatchObject({ status: 'delivered', deliveryConfirmedBy: 'seller' });
    expect(order.fulfilments[0].shippedAt).toBeInstanceOf(Date);
    expect(order.paymentStatus).toBe('paid');
  });

  it('does not pay the shop the cash it already holds, and books our commission', async () => {
    order = codOrder();
    await call(updateOrderStatus, { status: 'delivered' });
    order.fulfilments[0].deliveredAt = new Date(Date.now() - 30 * 86400000);
    expect(isPayableLine(order.items[0], SHOP, order.fulfilments)).toBe(false);
    expect(sellerPayoutStateFor(order, SHOP).state).toBe('with_you');
    expect(SellerCharge.create.mock.calls[0][0]).toMatchObject({ kind: 'cod_commission', amount: 80, orderNumber: 'SMP-COD' });
  });

  it('charges the platform\'s own shop nothing', async () => {
    shop.isPlatformOwned = true;
    order = codOrder();
    await call(updateOrderStatus, { status: 'delivered' });
    expect(SellerCharge.create).not.toHaveBeenCalled();
  });

  it('leaves an order paid online alone: that money is with us', async () => {
    order = realOrder({ items: [line(SHOP, 1000, 1, { commissionAmount: 80, sellerEarning: 920 })] });
    await call(updateOrderStatus, { status: 'delivered' });
    expect(order.fulfilments[0].cashWithSeller).toBe(false);
    expect(SellerCharge.create).not.toHaveBeenCalled();
  });
});

describe('commission in the payout', () => {
  it('waits for a payout big enough, and is never written off', async () => {
    const claimed = [];
    const payout = { _id: 'p', netPayable: 50, deductions: 0 };
    await applyChargesToPayout(payout, { findUnclaimed: async () => [{ _id: 'c', kind: 'cod_commission', amount: 80 }], claim: async (ids) => claimed.push(...ids) });
    expect(payout.netPayable).toBe(50);
    expect(claimed).toEqual([]);
  });
});

describe('a refund to send by hand', () => {
  const returned = () => {
    order = codOrder({ paymentStatus: 'paid' });
    Object.assign(order.fulfilments[0], { status: 'delivered', deliveredAt: new Date(), returnStage: 'picked' });
  };

  it('is written on the order and the admin is told', async () => {
    returned();
    await receiveReturn(order, { by: 'seller', actorId: SHOP, sellerId: SHOP });
    expect(order.items[0]).toMatchObject({ refundStatus: 'owed', refundAmount: 1060 });
    await vi.waitFor(() => expect(notifier.notifyAdmins).toHaveBeenCalled());
    expect(notifier.notifyAdmins.mock.calls[0][0].title).toMatch(/by hand/i);
  });

  it('drops the commission on a sale that came back', async () => {
    returned();
    order.fulfilments[0].cashWithSeller = true;
    await receiveReturn(order, { by: 'seller', actorId: SHOP, sellerId: SHOP });
    expect(SellerCharge.deleteMany.mock.calls[0][0]).toMatchObject({ kind: 'cod_commission', payoutId: null });
  });

  it('is closed by the admin with the transfer\'s reference, once', async () => {
    returned();
    await receiveReturn(order, { by: 'seller', actorId: SHOP, sellerId: SHOP });
    expect((await call(markRefundSent, { reference: '' })).code).toBe(400);
    expect((await call(markRefundSent, { reference: 'UTR123456' })).code).toBe(200);
    expect(order.items[0]).toMatchObject({ refundStatus: 'completed', refundId: 'UTR123456' });
    expect((await call(markRefundSent, { reference: 'UTR999999' })).code).toBe(400);
  });
});

describe('a return whose stock cannot be raised', () => {
  it('is saved before the shelf is touched, so the refund cannot go out twice', async () => {
    order = realOrder({ items: [line(SHOP, 1000)] });
    Object.assign(order.fulfilments[0], { status: 'delivered', deliveredAt: new Date(), returnStage: 'picked' });
    inventory.applyInventoryChange = vi.fn(async () => { throw new Error('product is gone'); });
    const first = await receiveReturn(order, { by: 'seller', actorId: SHOP, sellerId: SHOP });
    expect(first.ok).toBe(true);
    expect(order.save).toHaveBeenCalled();
    expect((await receiveReturn(order, { by: 'seller', actorId: SHOP, sellerId: SHOP })).ok).toBe(false);
    expect(refunds.refundPayment).toHaveBeenCalledTimes(1);
  });
});

describe('refusing a return', () => {
  it('has one door, and it asks for photos', async () => {
    order = realOrder({ items: [line(SHOP, 1000)] });
    Object.assign(order.fulfilments[0], { status: 'delivered', deliveredAt: new Date(), returnStage: 'picked' });
    const res = await call(settleReturn, { action: 'reject', reason: 'not my item' });
    expect(res.code).toBe(400);
    expect(res.body.message).toMatch(/photo/i);
    expect(order.fulfilments[0].returnStage).toBe('picked');
  });

  it('decided for the shop ends the return, so its money is no longer held', async () => {
    order = realOrder({ items: [line(SHOP, 1000)] });
    Object.assign(order.fulfilments[0], { status: 'delivered', deliveredAt: new Date(), returnStage: 'picked', disputeStatus: 'open', disputeRaisedBy: 'seller' });
    await call(resolveDispute, { inFavourOf: 'seller', resolution: 'The photos show a different item' });
    expect(order.fulfilments[0].returnStage).toBe('rejected');
    expect(payoutBlockedReason(order.fulfilments[0])).toBe(null);
  });
});
