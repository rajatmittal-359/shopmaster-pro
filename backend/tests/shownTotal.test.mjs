/**
 * The total a customer pressed the button under is the most they are charged,
 * and a closed shop sells nothing (27 Dec 2026).
 *
 * WHY
 *   Delivery is quoted again when the order is placed. A courier API that
 *   answered the first time and not the second changed the price in between,
 *   and a cash customer found out after ordering. The estimate used then was
 *   also measured from the house shop's city, whoever was sending the parcel.
 *   And a suspended shop's goods, already in a basket, could still be bought.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const mongoose = require('mongoose');
const Seller = require('../models/Seller');
const Cart = require('../models/Cart');
const Address = require('../models/Address');
const Product = require('../models/Product');
const shiprocket = require('../utils/shiprocketService');
const settings = require('../utils/liveSettings');
const notifier = require('../utils/notify');
const hidden = require('../utils/hiddenSellers');
const { calculateShipping, fallbackPrice } = require('../utils/shipping');
const { aboveShown } = require('../utils/priceOrder');
const { firstOnBreak } = require('../utils/vacation');
const customer = require('../controllers/customerController');
const admin = require('../controllers/adminController');

const id = () => new mongoose.Types.ObjectId();
const HOUSE = id();
const KOLKATA = id();
const line = (sellerId, weight, more = {}) => ({ productId: { _id: id(), sellerId, weight, price: 500, isActive: true, ...more }, quantity: 1, price: 500 });
const reply = () => { const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };

beforeEach(() => {
  process.env.SHIPROCKET_PICKUP_PINCODE = '302019';
  vi.spyOn(settings, 'liveSettings').mockResolvedValue(null);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(notifier, 'notify').mockResolvedValue({});
  vi.spyOn(hidden, 'forget').mockImplementation(() => {});
});
afterEach(async () => { await new Promise((r) => setImmediate(r)); vi.restoreAllMocks(); });

describe('the estimate when the courier does not answer', () => {
  beforeEach(() => {
    vi.spyOn(Seller, 'find').mockImplementation((f) => chainableQuery(f?.offersFreeShipping ? [] : [
      { userId: HOUSE, isPlatformOwned: true },
      { userId: KOLKATA, isPlatformOwned: false, pickupAddress: { pincode: '700001' } },
    ]));
  });

  it('is measured from the shop that sends', async () => {
    vi.spyOn(shiprocket, 'getShippingRate').mockRejectedValue(new Error('timeout'));
    expect((await calculateShipping([line(KOLKATA, 2)], { zipCode: '302001' }, false)).shippingCharges).toBe(fallbackPrice(2, '302001', '700001'));
    expect((await calculateShipping([line(KOLKATA, 2)], { zipCode: '302001' }, false)).shippingCharges).toBe(370);
    expect((await calculateShipping([line(KOLKATA, 2)], { zipCode: '700002' }, false)).shippingCharges).toBe(140);
  });

  it('is used for the one parcel nobody answered about, not for the whole basket', async () => {
    vi.spyOn(shiprocket, 'getShippingRate').mockImplementation(async (_d, _w, _c, o = {}) => {
      if (o.pickupPincode) throw new Error('timeout');
      return { data: { available_courier_companies: [{ courier_name: 'X', freight_charge: 60 }] } };
    });
    expect((await calculateShipping([line(HOUSE, 0.5), line(KOLKATA, 2)], { zipCode: '302001' }, false)).shippingCharges).toBe(430);
  });
});

describe('aboveShown', () => {
  it('stops an order that costs more than the page said, and only that', () => {
    expect(aboveShown(640, 570)).toMatch(/₹640.*₹570/);
    expect(aboveShown(570, 640)).toBe(null);
    expect(aboveShown(570.4, 570)).toBe(null);
    // An older page, still open during a release, sends nothing.
    for (const nothing of [undefined, null, '', 'abc']) expect(aboveShown(570, nothing)).toBe(null);
  });
});

describe('the preview', () => {
  const ask = async (cart) => {
    vi.spyOn(Address, 'findOne').mockResolvedValue({ zipCode: '302001' });
    vi.spyOn(Cart, 'findOne').mockReturnValue(chainableQuery(cart));
    vi.spyOn(shiprocket, 'getShippingRate').mockRejectedValue(new Error('timeout'));
    vi.spyOn(Seller, 'findOne').mockReturnValue(chainableQuery(null));
    const res = reply();
    await customer.previewTotals({ body: { shippingAddressId: id(), paymentMethod: 'cod' }, user: { _id: id() } }, res);
    return res;
  };

  it("prices the goods as the order will, not at the price of the day they went in the basket", async () => {
    vi.spyOn(Seller, 'find').mockReturnValue(chainableQuery([]));
    const res = await ask({ totalAmount: 400, items: [{ ...line(HOUSE, 0.5), price: 400 }] });
    expect(res.body.itemsTotal).toBe(500);
    expect(res.body.items[0].price).toBe(500);
  });
});

describe('a closed shop', () => {
  const rows = (r) => vi.spyOn(Seller, 'find').mockReturnValue(chainableQuery([r]));

  it('is refused at checkout like one on a break, without saying why to a customer', async () => {
    for (const closed of [{ status: 'suspended' }, { status: 'active', kycStatus: 'rejected' }]) {
      rows({ userId: KOLKATA, businessName: 'Test shop', ...closed });
      const hit = await firstOnBreak([KOLKATA]);
      expect(hit.message).toMatch(/not taking orders/i);
      expect(hit.message).not.toMatch(/suspend|reject/i);
      vi.mocked(Seller.find).mockRestore();
    }
    rows({ userId: KOLKATA, businessName: 'Test shop', status: 'active', kycStatus: 'verified' });
    expect(await firstOnBreak([KOLKATA])).toBe(null);
  });

  it('cannot be added to a basket', async () => {
    rows({ userId: KOLKATA, businessName: 'Test shop', status: 'suspended' });
    vi.spyOn(Cart, 'findOne').mockResolvedValue({ items: [], save: vi.fn() });
    vi.spyOn(Product, 'findById').mockResolvedValue({ _id: id(), sellerId: KOLKATA, isActive: true, stock: 5, price: 500 });
    const res = reply();
    await customer.addToCart({ body: { productId: String(id()), quantity: 1 }, user: { _id: id() } }, res);
    expect(res.code).toBe(400);
  });
});

describe('the admin stops and starts a shop', () => {
  const shop = (more = {}) => { const s = { _id: id(), userId: KOLKATA, businessName: 'Test shop', status: 'active', pickupAddress: {}, save: vi.fn(async () => s), ...more }; vi.spyOn(Seller, 'findById').mockResolvedValue(s); return s; };
  const press = async (fn, body = {}) => { const res = reply(); await fn({ params: { sellerId: String(id()) }, body, user: { _id: id() } }, res); await new Promise((r) => setImmediate(r)); return res; };

  it('stopping needs a reason, and the shop is told it', async () => {
    const s = shop();
    expect((await press(admin.suspendSeller)).code).toBe(400);
    expect(s.status).toBe('active');
    await press(admin.suspendSeller, { reason: 'Orders not sent' });
    expect(s.status).toBe('suspended');
    const m = notifier.notify.mock.calls[0][0];
    expect(m).toMatchObject({ userId: KOLKATA, category: 'account' });
    expect(m.mail.text).toMatch(/Orders not sent/);
    expect(m.mail.text).toMatch(/orders you already have/i);
  });

  it('starting again needs a pickup the courier knows, then the shop is told', async () => {
    const s = shop({ status: 'suspended' });
    const no = await press(admin.activateSeller);
    expect(no.code).toBe(400);
    expect(no.body.message).toMatch(/Shiprocket/);
    expect(s.status).toBe('suspended');
    s.pickupAddress.shiprocketNickname = 'test-shop';
    expect((await press(admin.activateSeller)).code).toBe(200);
    expect(notifier.notify).toHaveBeenCalledTimes(1);
  });

  it('the house shop uses the platform pickup, so it is not asked for one', async () => {
    shop({ status: 'suspended', isPlatformOwned: true });
    expect((await press(admin.activateSeller)).code).toBe(200);
  });

  it('approving asks for the same thing', async () => {
    shop({ isApproved: false });
    const save = vi.spyOn(Seller, 'findByIdAndUpdate');
    expect((await press(admin.approveSeller)).code).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });
});

it('the sellers list carries no bank account and no full PAN', () => {
  const out = admin.withoutMoneyDetails({ businessName: 'A', bankDetails: { accountNumber: '123456789' }, application: { pan: 'ABCDE1234F', phone: '9' } });
  expect(JSON.stringify(out)).not.toMatch(/123456789|ABCDE1234F/);
  expect(out.application).toMatchObject({ pan: '••••••234F', phone: '9' });
});
