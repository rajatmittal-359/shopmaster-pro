/**
 * A courier that takes the call and never answers (27 Dec 2026).
 *
 * WHY
 *   Checkout already had a way out when Shiprocket is down: charge the weight
 *   band and carry on. But that road opens on an ERROR, and axios waits for
 *   ever unless it is told not to. So the courier refusing was safe, and the
 *   courier being silent held the customer - and the open transaction with
 *   their stock in it - until the browser gave up after a minute.
 *
 *   axios itself is stood in for here: it answers late or not at all, and
 *   honours the `timeout` it was given exactly as the real one does.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const axios = require('axios');
const mongoose = require('mongoose');
const Seller = require('../models/Seller');
const settings = require('../utils/liveSettings');
const { calculateShipping, getDeliveryOptions, fallbackPrice } = require('../utils/shipping');

const address = { zipCode: '560038' };
const basket = [{ productId: { _id: new mongoose.Types.ObjectId(), sellerId: new mongoose.Types.ObjectId(), weight: 1, price: 500, isActive: true }, quantity: 1 }];

/** Never answers; gives up only if the caller said when. */
const silent = (config = {}) =>
  new Promise((_, reject) => {
    if (config.timeout) setTimeout(() => reject(Object.assign(new Error(`timeout of ${config.timeout}ms exceeded`), { code: 'ECONNABORTED' })), config.timeout);
  });

const originals = {};
beforeEach(() => {
  vi.useFakeTimers();
  originals.email = process.env.SHIPROCKET_API_EMAIL;
  originals.password = process.env.SHIPROCKET_API_PASSWORD;
  process.env.SHIPROCKET_API_EMAIL = 'ops@example.com';
  process.env.SHIPROCKET_API_PASSWORD = 'x';
  vi.spyOn(settings, 'liveSettings').mockResolvedValue(null);
  vi.spyOn(Seller, 'find').mockImplementation(() => chainableQuery([]));
  vi.spyOn(Seller, 'findOne').mockImplementation(() => chainableQuery(null));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const [k, v] of [['SHIPROCKET_API_EMAIL', originals.email], ['SHIPROCKET_API_PASSWORD', originals.password]]) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** What a promise came to within `ms` of the customer's time, or 'still waiting'. */
const within = async (ms, promise) => {
  let out = 'still waiting';
  promise.then((v) => (out = v), (e) => (out = e));
  await vi.advanceTimersByTimeAsync(ms);
  return out;
};

describe('Shiprocket takes the call and says nothing', () => {
  // The login test runs first: a token, once had, is kept for nine days.
  it('at login: the basket is priced by weight', async () => {
    vi.spyOn(axios, 'post').mockImplementation((url, body, config) => silent(config));
    const r = await within(10_000, calculateShipping(basket, address, false));
    expect(r).toMatchObject({ shippingCharges: fallbackPrice(1, address.zipCode), shippingCourier: 'Standard Shipping' });
  });

  it('at the rate card: the basket is priced by weight', async () => {
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { token: 't' } });
    vi.spyOn(axios, 'get').mockImplementation((url, config) => silent(config));
    const r = await within(10_000, calculateShipping(basket, address, false));
    expect(r).toMatchObject({ shippingCharges: fallbackPrice(1, address.zipCode), shippingCourier: 'Standard Shipping' });
  });

  it('checkout asks more than once, and still ends long before the browser gives up', async () => {
    vi.spyOn(axios, 'post').mockImplementation((url, body, config) => silent(config));
    vi.spyOn(axios, 'get').mockImplementation((url, config) => silent(config));
    const r = await within(30_000, getDeliveryOptions(basket, address, false));
    expect(r[0]).toMatchObject({ id: 'standard', price: fallbackPrice(1, address.zipCode) });
  });
});
