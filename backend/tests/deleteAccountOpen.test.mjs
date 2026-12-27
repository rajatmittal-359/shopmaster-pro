/**
 * Leaving with something still open (27 Dec 2026).
 *
 * The account page says "Open orders must finish first" and the controller's
 * own note says a seller with money owed waits for it. Neither was kept: a
 * customer could go with a parcel on the way, a seller with a payout unpaid,
 * and the addresses of open orders went with them because the lookup named a
 * field orders do not have.
 *
 * The queries run against real order shapes through `sift` - the matcher
 * Mongoose itself carries - so a wrong field name fails here. The older test
 * answered the lookup from a mock, which is how that one got through.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const request = require('supertest');
const jwt = require('jsonwebtoken');
const siftModule = require('sift');
const app = require('../app');
const User = require('../models/User');
const Order = require('../models/Order');
const Payout = require('../models/Payout');
const Product = require('../models/Product');
const Seller = require('../models/Seller');
const Address = require('../models/Address');
const AuthEvent = require('../models/AuthEvent');
const capabilities = require('../utils/capabilities');
const { scrubDeletedAccounts } = require('../jobs/retention');

const sift = siftModule.default || siftModule;
const ME = '507f1f77bcf86cd799439011';
const OTHER = '507f1f77bcf86cd799439022';
const bearer = jwt.sign({ userId: ME, tv: 0, sid: 's1' }, process.env.JWT_SECRET);
const reauth = jwt.sign({ userId: ME, sid: 's1', purpose: 'reauth' }, process.env.JWT_SECRET);
const leave = () => request(app).delete('/api/auth/me').set('Authorization', `Bearer ${bearer}`).set('X-Reauth', reauth);

/** One order, one parcel, in the shape Mongo holds; `f` is the parcel. */
const order = ({ f = {}, ...rest } = {}) => {
  const parcel = { sellerId: OTHER, status: 'delivered', returnStage: null, replacementStage: null, disputeStatus: null, ...f };
  return {
    customerId: ME, status: parcel.status, paymentMethod: 'cod', paymentStatus: 'pending', shippingAddressId: 'addr-used',
    items: [{ sellerId: parcel.sellerId, status: 'active', payoutId: null }], fulfilments: [parcel], ...rest,
  };
};

let doc;
let orders;
let payouts;
let shop;
let sells;
let addressDelete;
beforeEach(() => {
  orders = [];
  payouts = [];
  shop = { isPlatformOwned: false };
  sells = false;
  doc = { _id: ME, name: 'Asha', email: 'asha@example.com', role: 'customer', isVerified: true, isBlocked: false, tokenVersion: 0, save: vi.fn(async function save() { return this; }) };
  vi.spyOn(User, 'findById').mockImplementation(() => chainableQuery(doc));
  vi.spyOn(Order, 'countDocuments').mockImplementation(async (q) => orders.filter(sift(q)).length);
  vi.spyOn(Order, 'distinct').mockImplementation(async (field, q) => [...new Set(orders.filter(sift(q)).map((o) => o[field]))]);
  vi.spyOn(Payout, 'countDocuments').mockImplementation(async (q) => payouts.filter(sift(q)).length);
  vi.spyOn(Seller, 'findOne').mockImplementation(() => chainableQuery(sells ? shop : null));
  vi.spyOn(Seller, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
  vi.spyOn(Product, 'updateMany').mockResolvedValue({ modifiedCount: 1 });
  vi.spyOn(capabilities, 'capabilitiesFor').mockImplementation(async (u) => ({ seller: sells || u.role === 'seller', admin: u.role === 'admin' }));
  for (const name of ['Session', 'Cart', 'Wishlist', 'Notification', 'PushSubscription']) vi.spyOn(require(`../models/${name}`), 'deleteMany').mockResolvedValue({});
  addressDelete = vi.spyOn(Address, 'deleteMany').mockResolvedValue({});
  vi.spyOn(AuthEvent, 'create').mockResolvedValue({});
});
afterEach(() => vi.restoreAllMocks());

const refused = async (words) => {
  const res = await leave();
  expect(res.status).toBe(400);
  expect(res.body.message).toMatch(words);
  expect(doc.save).not.toHaveBeenCalled();
  expect(Seller.updateOne).not.toHaveBeenCalled();
};

describe('a customer', () => {
  it('leaves once every order is over, and the addresses those orders used stay', async () => {
    orders = [order(), order({ shippingAddressId: 'addr-old', f: { status: 'cancelled' } }), order({ customerId: OTHER, shippingAddressId: 'not-mine', f: { status: 'shipped' } })];
    expect((await leave()).status).toBe(200);
    expect(addressDelete).toHaveBeenCalledWith({ userId: ME, _id: { $nin: ['addr-used', 'addr-old'] } });
  });

  it.each([
    ['waiting to be packed', { status: 'pending' }],
    ['being packed', { status: 'processing' }],
    ['on the way', { status: 'shipped' }],
    ['delivered with a return asked for', { returnStage: 'requested' }],
    ['delivered with the return collected', { returnStage: 'picked' }],
    ['delivered with a dispute open', { disputeStatus: 'open' }],
    ['delivered with a replacement travelling', { replacementStage: 'shipped' }],
  ])('is asked to finish an order %s', async (_, f) => {
    orders = [order({ f })];
    await refused(/order/i);
  });

  it('is not held by a checkout that was never paid, nor by a return already settled', async () => {
    orders = [order({ paymentMethod: 'razorpay', f: { status: 'pending' } }), order({ f: { returnStage: 'rejected' } }), order({ f: { status: 'returned', returnStage: 'received' } })];
    expect((await leave()).status).toBe(200);
  });

  it('is held by one that was paid', async () => {
    orders = [order({ paymentMethod: 'razorpay', paymentStatus: 'paid', f: { status: 'pending' } })];
    await refused(/order/i);
  });
});

describe('a seller', () => {
  beforeEach(() => { doc.role = 'seller'; sells = true; });
  const sale = (extra) => order({ customerId: OTHER, paymentStatus: 'paid', ...extra, f: { sellerId: ME, ...extra?.f } });

  it('is not held by another shop\'s parcel in a shared order', async () => {
    orders = [sale({ items: [{ sellerId: ME, status: 'active', payoutId: 'po-1' }], fulfilments: [{ sellerId: ME, status: 'delivered' }, { sellerId: OTHER, status: 'shipped' }] })];
    expect((await leave()).status).toBe(200);
  });

  it.each([
    ['to send', { status: 'processing' }],
    ['coming back', { returnStage: 'picked' }],
    ['in dispute', { disputeStatus: 'open' }],
  ])('is held by their own parcel %s', async (_, f) => {
    orders = [sale({ f, items: [{ sellerId: ME, status: 'active', payoutId: 'po-1' }] })];
    await refused(/parcel/i);
  });

  it('waits for a payout that is raised but not paid', async () => {
    payouts = [{ sellerId: ME, status: 'pending' }];
    await refused(/payout/i);
  });

  it('waits for a delivered, paid sale no payout has taken yet', async () => {
    orders = [sale()];
    await refused(/payout/i);
  });

  it('leaves when every payout is paid', async () => {
    payouts = [{ sellerId: ME, status: 'paid' }, { sellerId: OTHER, status: 'pending' }];
    orders = [sale({ items: [{ sellerId: ME, status: 'active', payoutId: 'po-1' }] })];
    expect((await leave()).status).toBe(200);
  });

  it('is not asked to wait for a payout when the shop is the platform\'s own, which is never paid one', async () => {
    shop = { isPlatformOwned: true };
    orders = [sale()];
    expect((await leave()).status).toBe(200);
  });

  it('who began as a customer is a seller here too: the shop closes and its products come off sale', async () => {
    doc.role = 'customer';
    expect((await leave()).status).toBe(200);
    expect(Seller.updateOne).toHaveBeenCalledWith({ userId: ME }, expect.objectContaining({ status: 'suspended' }));
    expect(Product.updateMany).toHaveBeenCalledWith({ sellerId: ME }, { isActive: false });
  });
});

describe('the shop that closed leaves the site at once', () => {
  // hiddenSellers.forget() also tells the web server to drop its copies.
  const hidden = require('../utils/hiddenSellers');
  let forget;
  beforeEach(() => { forget = vi.spyOn(hidden, 'forget').mockImplementation(() => {}); });

  it('after the account is saved - a page rebuilt before that is stored as it was', async () => {
    doc.role = 'seller';
    sells = true;
    expect((await leave()).status).toBe(200);
    expect(forget).toHaveBeenCalledTimes(1);
    expect(forget.mock.invocationCallOrder[0]).toBeGreaterThan(doc.save.mock.invocationCallOrder[0]);
    expect(forget.mock.invocationCallOrder[0]).toBeGreaterThan(Product.updateMany.mock.invocationCallOrder[0]);
  });

  it('a customer had no shop, so nothing is dropped', async () => {
    expect((await leave()).status).toBe(200);
    expect(forget).not.toHaveBeenCalled();
  });
});

it('a year on, the bank details of a customer who opened a shop go too', async () => {
  sells = true;
  vi.spyOn(User, 'find').mockImplementation(() => chainableQuery([{ _id: ME, role: 'customer' }]));
  vi.spyOn(User, 'updateOne').mockResolvedValue({});
  vi.spyOn(Address, 'updateMany').mockResolvedValue({ modifiedCount: 0 });
  const wipe = vi.spyOn(Seller, 'updateMany').mockResolvedValue({ modifiedCount: 1 });
  expect((await scrubDeletedAccounts()).sellers).toBe(1);
  expect(wipe.mock.calls[0][1].$set['bankDetails.accountNumber']).toBe('');
});
