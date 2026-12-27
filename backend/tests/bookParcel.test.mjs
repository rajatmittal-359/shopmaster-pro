/**
 * Booking the courier - by the seller, and by the admin for the seller.
 *
 * Both go through utils/bookParcel, so there is one set of checks and one way
 * the record is written. What differs is who is named on it.
 *
 * The order store below runs the real filters (sift) and applies the real
 * array filters, because the double-booking guard IS a filter: a mock that
 * always said "matched" would pass with no guard at all.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const siftModule = require('sift');
const sift = siftModule.default || siftModule;

const app = require('../app');
const Order = require('../models/Order');
const User = require('../models/User');
const Seller = require('../models/Seller');
const Address = require('../models/Address');
const shipment = require('../utils/shipmentBooking');
const notifySeller = require('../utils/notifySeller');
const notifyCustomer = require('../utils/notifyCustomer');

const ADMIN = new mongoose.Types.ObjectId();
const SELLER = new mongoose.Types.ObjectId();
const OTHER = new mongoose.Types.ObjectId();
const CUSTOMER = new mongoose.Types.ObjectId();
const ORDER_ID = new mongoose.Types.ObjectId();
const ROLE = new Map([[String(ADMIN), 'admin'], [String(SELLER), 'seller'], [String(OTHER), 'seller'], [String(CUSTOMER), 'customer']]);

const BOOKED = {
  ok: true,
  pickupScheduled: true,
  update: { status: 'shipped', shippingProvider: 'shiprocket', shippingCourierName: 'Xpressbees', shippingAwb: 'AWB1', shippingOrderId: '9', shippingTrackingUrl: 'https://t/1' },
};

const originals = {};
let order;
let shop;

const parcel = (sellerId, over = {}) => ({ sellerId, status: 'pending', dispatchBy: new Date('2026-12-14'), bookingAttempts: 0, bookingStartedAt: null, ...over });
const ids = (v) => JSON.parse(JSON.stringify(v));
/** Dates must stay dates for $lt; ids are compared as text. */
const plain = (v) => {
  if (v instanceof Date || v === null || typeof v !== 'object') return v;
  if (v instanceof mongoose.Types.ObjectId) return String(v);
  if (Array.isArray(v)) return v.map(plain);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
};

const updateOne = async (filter, update, opts = {}) => {
  if (!sift(plain(filter))(plain(order))) return { matchedCount: 0, modifiedCount: 0 };
  const mine = String(opts.arrayFilters?.[0]?.['mine.sellerId']);
  const put = (path, fn) => {
    const m = path.match(/^fulfilments\.\$\[mine\]\.(.+)$/);
    if (!m) { order[path] = fn(order[path]); return; }
    order.fulfilments.filter((f) => String(f.sellerId) === mine).forEach((f) => { f[m[1]] = fn(f[m[1]]); });
  };
  Object.entries(update.$set || {}).forEach(([k, v]) => put(k, () => v));
  Object.entries(update.$inc || {}).forEach(([k, v]) => put(k, (was) => (was || 0) + v));
  return { matchedCount: 1, modifiedCount: 1 };
};

const bearer = (id) => `Bearer ${jwt.sign({ userId: String(id), role: ROLE.get(String(id)) }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;
const fresh = (id) => jwt.sign({ userId: String(id), purpose: 'reauth' }, process.env.JWT_SECRET);

const asSeller = (who = SELLER) => request(app).post(`/api/seller/orders/${ORDER_ID}/ship`).set('Authorization', bearer(who)).send({});
const asAdmin = (body = { sellerId: String(SELLER), reason: 'The shop asked me to' }, { who = ADMIN, stepUp = true, id = ORDER_ID } = {}) => {
  const r = request(app).post(`/api/admin/orders/${id}/ship`).set('Authorization', bearer(who));
  return (stepUp ? r.set('X-Reauth', fresh(who)) : r).send(body);
};

beforeEach(() => {
  order = {
    _id: ORDER_ID,
    orderNumber: 'SMP-TEST',
    customerId: CUSTOMER,
    status: 'pending',
    paymentMethod: 'cod',
    paymentStatus: 'pending',
    deliveryOption: 'standard',
    shippingAddressId: new mongoose.Types.ObjectId(),
    shippingAwb: null,
    shippingOrderId: null,
    items: [{ sellerId: SELLER, name: 'Suit', quantity: 1, price: 749, status: 'active' }],
    fulfilments: [parcel(SELLER)],
  };
  shop = { userId: SELLER, businessName: 'Test shop', status: 'active', isApproved: true, kycStatus: 'verified', pickupAddress: { address1: 'x', pincode: '302001', phone: '9', shiprocketNickname: 'test-shop' } };

  Object.assign(originals, {
    userFindById: User.findById, sellerFindOne: Seller.findOne, orderFindOne: Order.findOne, orderFindById: Order.findById,
    updateOne: Order.updateOne, address: Address.findById, book: shipment.bookForOrder, shipped: notifyCustomer.shipped, told: notifySeller.courierBookedByAdmin,
  });

  User.findById = vi.fn((id) => chainableQuery({ _id: new mongoose.Types.ObjectId(String(id)), role: ROLE.get(String(id)), isVerified: true, email: 'u@test.local', name: 'U' }));
  Seller.findOne = vi.fn(() => chainableQuery(shop));
  const snapshot = () => ({ ...order, fulfilments: order.fulfilments.map((f) => ({ ...f })), toObject: () => ids(order) });
  Order.findOne = vi.fn((filter) => chainableQuery(sift(plain(filter))(plain(order)) ? snapshot() : null));
  Order.findById = vi.fn((id) => chainableQuery(String(id) === String(ORDER_ID) ? snapshot() : null));
  Order.updateOne = vi.fn(updateOne);
  Address.findById = vi.fn(() => chainableQuery({ phoneNumber: '9000000000', city: 'Jaipur' }));
  shipment.bookForOrder = vi.fn(async () => BOOKED);
  notifyCustomer.shipped = vi.fn(async () => {});
  notifySeller.courierBookedByAdmin = vi.fn(async () => {});
});

afterEach(() => {
  User.findById = originals.userFindById;
  Seller.findOne = originals.sellerFindOne;
  Order.findOne = originals.orderFindOne;
  Order.findById = originals.orderFindById;
  Order.updateOne = originals.updateOne;
  Address.findById = originals.address;
  shipment.bookForOrder = originals.book;
  notifyCustomer.shipped = originals.shipped;
  notifySeller.courierBookedByAdmin = originals.told;
});

describe('the seller books their own parcel', () => {
  it('books it, and the record says the seller did', async () => {
    const res = await asSeller();
    expect(res.status).toBe(200);
    expect(res.body.tracking.trackingNumber).toBe('AWB1');
    expect(order.fulfilments[0]).toMatchObject({ status: 'shipped', awb: 'AWB1', bookedBy: 'seller', bookedReason: null, bookingStartedAt: null });
    expect(String(order.fulfilments[0].bookedById)).toBe(String(SELLER));
    expect(notifySeller.courierBookedByAdmin).not.toHaveBeenCalled();
  });

  it('cannot book another shop\'s order', async () => {
    expect((await asSeller(OTHER)).status).toBe(404);
    expect(shipment.bookForOrder).not.toHaveBeenCalled();
  });

  it('writes a refused booking down and lets it be tried again', async () => {
    shipment.bookForOrder = vi.fn(async () => ({ ok: false, reason: 'Please recharge your wallet' }));
    const res = await asSeller();
    expect(res.status).toBe(409);
    expect(res.body.kind).toBe('wallet');
    expect(order.fulfilments[0]).toMatchObject({ status: 'pending', bookingFailedKind: 'wallet', bookingAttempts: 1, bookingStartedAt: null });

    shipment.bookForOrder = vi.fn(async () => BOOKED);
    expect((await asSeller()).status).toBe(200);
    expect(order.fulfilments[0].bookingFailedReason).toBe(null);
  });
});

describe('the admin books it for the shop', () => {
  it('books the same way, for that shop, and names the admin and the reason', async () => {
    const res = await asAdmin();
    expect(res.status).toBe(200);
    expect(shipment.bookForOrder.mock.calls[0][2].pickupLocation).toBe('test-shop');
    expect(order.fulfilments[0]).toMatchObject({ status: 'shipped', awb: 'AWB1', bookedBy: 'admin', bookedReason: 'The shop asked me to' });
    expect(String(order.fulfilments[0].bookedById)).toBe(String(ADMIN));
    // Text here would match no parcel in MongoDB, and the double above cannot tell.
    for (const [, , opts] of Order.updateOne.mock.calls) expect(opts.arrayFilters[0]['mine.sellerId']).toBeInstanceOf(mongoose.Types.ObjectId);
  });

  it('tells the shop, and the customer hears what they always hear', async () => {
    await asAdmin();
    await new Promise((r) => setImmediate(r));
    await vi.waitFor(() => expect(notifyCustomer.shipped).toHaveBeenCalledTimes(1));
    expect(notifySeller.courierBookedByAdmin).toHaveBeenCalledTimes(1);
    const [orderId, sellerId, facts] = notifySeller.courierBookedByAdmin.mock.calls[0];
    expect([String(orderId), String(sellerId)]).toEqual([String(ORDER_ID), String(SELLER)]);
    expect(facts).toMatchObject({ reason: 'The shop asked me to', courierName: 'Xpressbees', awb: 'AWB1' });
  });

  it('needs a reason, and the password again', async () => {
    expect((await asAdmin({ sellerId: String(SELLER), reason: ' ' })).status).toBe(400);
    const cold = await asAdmin(undefined, { stepUp: false });
    expect(cold.status).toBe(401);
    expect(cold.body.code).toBe('reauth');
    expect(shipment.bookForOrder).not.toHaveBeenCalled();
  });

  it('is the admin\'s alone', async () => {
    for (const who of [SELLER, CUSTOMER]) expect((await asAdmin(undefined, { who })).status).toBe(403);
    expect(shipment.bookForOrder).not.toHaveBeenCalled();
  });

  it('refuses a shop that is not on the order, and ids that are not ids', async () => {
    expect((await asAdmin({ sellerId: String(OTHER), reason: 'because' })).status).toBe(404);
    expect((await asAdmin({ sellerId: { $ne: null }, reason: 'because' })).status).toBe(400);
    expect((await asAdmin(undefined, { id: 'nope' })).status).toBe(400);
    expect(shipment.bookForOrder).not.toHaveBeenCalled();
  });

  it('touches only the named shop\'s parcel', async () => {
    order.items.push({ sellerId: OTHER, name: 'Ring', quantity: 1, price: 100, status: 'active' });
    order.fulfilments.push(parcel(OTHER));
    await asAdmin();
    expect(order.fulfilments[1]).toMatchObject({ status: 'pending' });
    expect(order.fulfilments[1].awb).toBeUndefined();
  });

  it('does not send an order nobody has paid for', async () => {
    order.paymentMethod = 'razorpay';
    expect((await asAdmin()).status).toBe(400);
    expect(shipment.bookForOrder).not.toHaveBeenCalled();
  });

  it('tells the admin, in the admin\'s words, when the shop has no pickup address', async () => {
    shop.pickupAddress = {};
    const res = await asAdmin();
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/this shop/i);
    expect(res.body.message).not.toMatch(/your pickup/i);
  });
});

describe('a basket from two shops', () => {
  beforeEach(() => {
    order.items.push({ sellerId: OTHER, name: 'Ring', quantity: 1, price: 100, status: 'active' });
    order.fulfilments.push(parcel(OTHER));
  });

  it('gives the courier that shop\'s goods alone, and keeps the ids on its parcel', async () => {
    shipment.bookForOrder = vi.fn(async () => ({ ...BOOKED, update: { ...BOOKED.update, shippingShipmentId: '8' } }));
    expect((await asSeller()).status).toBe(200);
    expect(shipment.bookForOrder.mock.calls[0][0].items.map((i) => i.name)).toEqual(['Suit']);
    expect(order.fulfilments[0]).toMatchObject({ awb: 'AWB1', shippingOrderId: '9', shipmentId: '8', shippingProvider: 'shiprocket', trackingUrl: 'https://t/1' });
  });

  it('does not call the order shipped while the other shop is still packing', async () => {
    await asSeller();
    expect(order.status).toBe('pending');
  });

  it('keeps a half-made shipment on the parcel it belongs to', async () => {
    shipment.bookForOrder = vi.fn(async () => ({ ok: false, reason: 'recharge your wallet', update: { shippingOrderId: '900', shippingShipmentId: '800' } }));
    await asSeller();
    expect(order.fulfilments[0]).toMatchObject({ shippingOrderId: '900', shipmentId: '800' });
    expect(order.fulfilments[1].shippingOrderId).toBeUndefined();
    expect(order.shippingOrderId).toBe(null);
  });
});

describe('one parcel, one courier', () => {
  it('books once when the seller and the admin press together', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    shipment.bookForOrder = vi.fn(async () => { await gate; return BOOKED; });
    const both = Promise.all([asSeller(), asAdmin()]);
    await vi.waitFor(() => expect(shipment.bookForOrder).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 60));
    release();
    const codes = (await both).map((r) => r.status).sort();
    expect(codes).toEqual([200, 409]);
    expect(shipment.bookForOrder).toHaveBeenCalledTimes(1);
  });

  it('does not book a parcel that has already gone or was called off', async () => {
    for (const status of ['shipped', 'delivered', 'cancelled']) {
      order.fulfilments[0].status = status;
      expect((await asAdmin()).status).toBe(409);
    }
    expect(shipment.bookForOrder).not.toHaveBeenCalled();
  });

  it('lets go if the courier code throws, and after five minutes if the server died', async () => {
    shipment.bookForOrder = vi.fn(async () => { throw new Error('socket hang up'); });
    expect((await asAdmin()).status).toBe(500);
    expect(order.fulfilments[0].bookingStartedAt).toBe(null);

    shipment.bookForOrder = vi.fn(async () => BOOKED);
    order.fulfilments[0].bookingStartedAt = new Date(Date.now() - 60 * 1000);
    expect((await asAdmin()).status).toBe(409);
    order.fulfilments[0].bookingStartedAt = new Date(Date.now() - 6 * 60 * 1000);
    expect((await asAdmin()).status).toBe(200);
  });
});
