/**
 * One courier per PARCEL, not per order.
 *
 * WHY (27 Dec 2026)
 *   A courier's ids were kept on the order. In a basket from two shops the
 *   second shop was told "already booked", and the first shop's rider was
 *   booked for both shops' goods, asking for both shops' cash. And a booking
 *   that stopped halfway - shipment made, wallet empty, no AWB - read as
 *   "booked" for ever: it could not be tried again, nor the order cancelled.
 *   Every marketplace sends one shipment per seller (Flipkart's order API says
 *   it in so many words), so the courier belongs to the parcel.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { id, line, realOrder } from './helpers/realOrder.mjs';

const require = createRequire(import.meta.url);
const axios = require('axios');
const shiprocket = require('../utils/shiprocketBooking');
const notifier = require('../utils/notify');
const { bookForOrder, cancelForOrder, parcelOrder } = require('../utils/shipmentBooking');
const { courierOf, hasCourier, halfBooked, clearCourier } = require('../utils/deliveryTruth');
const { applyCourierUpdate } = require('../utils/applyCourierUpdate');
const { cancelOrderFor } = require('../utils/cancelOrder');
const refunds = require('../utils/refund');
const inventory = require('../controllers/inventoryController');

const A = id();
const B = id();
const ADDRESS = { street: '1 Test Lane', city: 'Jaipur', state: 'Rajasthan', zipCode: '302019', phoneNumber: '9876500001' };
const HALF = { shippingOrderId: '900', shipmentId: '800', awb: null };

const cod = (more = {}) => realOrder({ paymentMethod: 'cod', paymentStatus: 'pending', razorpayPaymentId: null, orderNumber: 'SMP-T', ...more });
const twoShops = (more = {}) => cod({ items: [line(A, 500, 2, { discountAmount: 100 }), line(B, 300)], shippingCharges: 60, ...more });

const kept = {};
beforeEach(() => {
  Object.assign(kept, { post: axios.post, get: axios.get, cancel: shiprocket.cancelShipment, refund: refunds.refundPayment, stock: inventory.applyInventoryChange, notify: notifier.notify, admins: notifier.notifyAdmins });
  notifier.notify = vi.fn(async () => {});
  notifier.notifyAdmins = vi.fn(async () => {});
  inventory.applyInventoryChange = vi.fn(async () => ({}));
  shiprocket.cancelShipment = vi.fn(async () => ({ ok: true }));
  axios.get = vi.fn(async () => ({ data: {} }));
  axios.post = vi.fn(async (url) => {
    if (url.endsWith('/auth/login')) return { data: { token: 't' } };
    if (url.endsWith('/orders/create/adhoc')) return { data: { order_id: 901, shipment_id: 801 } };
    if (url.endsWith('/courier/assign/awb')) return { data: { response: { data: { awb_code: 'AWB-NEW', courier_name: 'Delhivery' } } } };
    return { data: {} };
  });
});
afterEach(async () => {
  await new Promise((r) => setImmediate(r));
  Object.assign(axios, { post: kept.post, get: kept.get });
  shiprocket.cancelShipment = kept.cancel;
  refunds.refundPayment = kept.refund;
  inventory.applyInventoryChange = kept.stock;
  notifier.notify = kept.notify;
  notifier.notifyAdmins = kept.admins;
});

const sent = (end) => axios.post.mock.calls.filter(([url]) => url.endsWith(end)).map(([, body]) => body);

describe('two shops, two parcels', () => {
  it('sends only that shop\'s goods, under a reference of its own', async () => {
    const order = twoShops();
    expect((await bookForOrder(parcelOrder(order, B), ADDRESS)).ok).toBe(true);
    const [payload] = sent('/orders/create/adhoc');
    expect(payload.order_items.map((i) => i.selling_price)).toEqual([300]);
    expect(payload.sub_total).toBe(300);
    expect(payload.order_id).toBe('SMP-T-S2');
  });

  it('asks for the delivery charge at one door only', () => {
    const order = twoShops();
    expect(parcelOrder(order, A).shippingCharges).toBe(60);
    expect(parcelOrder(order, B).shippingCharges).toBe(0);
    order.fulfilments[0].status = 'cancelled';
    expect(parcelOrder(order, B).shippingCharges).toBe(60);
  });

  it('lets the second shop book after the first', async () => {
    const order = twoShops();
    Object.assign(order.fulfilments[0], { status: 'shipped', awb: 'AWB-A' });
    order.shippingAwb = 'AWB-A';
    order.shippingOrderId = '900';
    expect(hasCourier(order, order.fulfilments[1])).toBe(false);
    expect((await bookForOrder(parcelOrder(order, B), ADDRESS)).ok).toBe(true);
    expect((await bookForOrder(parcelOrder(order, A), ADDRESS)).ok).toBe(false);
  });

  it('calls off only its own courier', async () => {
    const order = twoShops();
    Object.assign(order.fulfilments[0], { status: 'shipped', awb: 'AWB-A', shippingOrderId: '900', shippingProvider: 'shiprocket' });
    Object.assign(order.fulfilments[1], { status: 'shipped', awb: 'AWB-B', shippingOrderId: '901', shippingProvider: 'shiprocket' });
    Object.assign(order, { shippingAwb: 'AWB-B', shippingOrderId: '901' });
    expect((await cancelForOrder(parcelOrder(order, A))).ok).toBe(true);
    expect(shiprocket.cancelShipment).toHaveBeenCalledWith('900');
    clearCourier(order, order.fulfilments[0]);
    expect(order.fulfilments[0].awb).toBe(null);
    expect(order.shippingAwb).toBe('AWB-B');
  });

  it('keeps a one-shop order exactly as it was', () => {
    const order = cod({ items: [line(A, 500)], shippingCharges: 60 });
    const parcel = parcelOrder(order, A);
    expect(parcel).toMatchObject({ orderNumber: 'SMP-T', shippingCharges: 60, reference: null });
    order.shippingAwb = 'OLD';
    expect(courierOf(order, order.fulfilments[0]).shippingAwb).toBe('OLD');
  });
});

describe('what the courier is told the goods are worth', () => {
  it('is what the customer pays, coupon taken off', async () => {
    await bookForOrder(parcelOrder(twoShops(), A), ADDRESS);
    const [payload] = sent('/orders/create/adhoc');
    expect(payload.sub_total).toBe(900);
    expect(payload.order_items[0]).toMatchObject({ units: 2, selling_price: 450 });
  });
});

describe('a booking that stopped halfway', () => {
  it('is not a courier carrying the parcel', () => {
    const order = cod({ items: [line(A, 500)] });
    Object.assign(order.fulfilments[0], HALF);
    expect(halfBooked(courierOf(order, order.fulfilments[0]))).toBe(true);
    expect(hasCourier(order, order.fulfilments[0])).toBe(false);
    // Borzo has no AWB of its own kind but always a tracking number; an order id alone is a booking.
    expect(hasCourier({ shippingOrderId: '1' }, {})).toBe(true);
  });

  it('goes on with the shipment that exists instead of making another', async () => {
    const order = cod({ items: [line(A, 500)] });
    Object.assign(order.fulfilments[0], HALF);
    const booked = await bookForOrder(parcelOrder(order, A), ADDRESS);
    expect(booked.ok).toBe(true);
    expect(sent('/orders/create/adhoc')).toHaveLength(0);
    expect(sent('/courier/assign/awb')[0].shipment_id).toBe('800');
    expect(booked.update).toMatchObject({ shippingAwb: 'AWB-NEW', shippingOrderId: '900', shippingShipmentId: '800' });
  });

  it('makes a new one when the old was cancelled at the courier', async () => {
    const order = cod({ items: [line(A, 500)] });
    Object.assign(order.fulfilments[0], HALF);
    const post = axios.post;
    axios.post = vi.fn(async (url, body) => {
      if (url.endsWith('/courier/assign/awb') && body.shipment_id === '800') throw { response: { data: { message: 'order is in cancelled state' } } };
      return post(url, body);
    });
    const booked = await bookForOrder(parcelOrder(order, A), ADDRESS);
    expect(booked.ok).toBe(true);
    expect(booked.update.shippingShipmentId).toBe('801');
  });

  it('does not stop the order being cancelled, and is called off with it', async () => {
    const order = cod({ items: [line(A, 500)] });
    Object.assign(order.fulfilments[0], HALF);
    expect((await cancelOrderFor(order, { by: 'customer', actorId: id() })).ok).toBe(true);
    await vi.waitFor(() => expect(shiprocket.cancelShipment).toHaveBeenCalledWith('900'));
    expect(order.fulfilments[0].shippingOrderId).toBe(null);
  });
});

describe('cancelling while the courier is being booked', () => {
  it('waits, so nobody is refunded for a parcel that then leaves', async () => {
    const order = cod({ items: [line(A, 500)] });
    order.fulfilments[0].bookingStartedAt = new Date();
    const no = await cancelOrderFor(order, { by: 'customer', actorId: id() });
    expect(no).toMatchObject({ ok: false, status: 409 });
    order.fulfilments[0].bookingStartedAt = new Date(Date.now() - 6 * 60 * 1000);
    expect((await cancelOrderFor(order, { by: 'customer', actorId: id() })).ok).toBe(true);
  });
});

describe('the courier says Cancelled', () => {
  it('gives the parcel back to the shop; it does not close a paid order', async () => {
    const order = realOrder({ items: [line(A, 500)] });
    Object.assign(order.fulfilments[0], { status: 'shipped', shippedAt: new Date(), awb: 'AWB-A', shippingProvider: 'shiprocket' });
    order.shippingAwb = 'AWB-A';
    const { events } = applyCourierUpdate(order, order.fulfilments[0], { status: 'Canceled' });
    await order.save();
    expect(order.status).toBe('processing');
    expect(order.fulfilments[0].awb).toBe(null);
    expect(events).toEqual(['courier_cancelled']);
    expect(hasCourier(order, order.fulfilments[0])).toBe(false);
  });

  it('leaves an order that was already called off alone', () => {
    const order = realOrder({ items: [line(A, 500)] });
    order.fulfilments[0].status = 'cancelled';
    expect(applyCourierUpdate(order, order.fulfilments[0], { status: 'Canceled' }).events).toEqual([]);
    expect(order.fulfilments[0].status).toBe('cancelled');
  });
});

describe('cash on delivery across two shops', () => {
  it('counts as collected when the last open parcel comes back undelivered', () => {
    const order = twoShops();
    order.fulfilments[0].status = 'delivered';
    Object.assign(order.fulfilments[1], { status: 'shipped', awb: 'AWB-B' });
    applyCourierUpdate(order, order.fulfilments[1], { status: 'RTO Delivered' });
    expect(order.paymentStatus).toBe('paid');
  });
});
