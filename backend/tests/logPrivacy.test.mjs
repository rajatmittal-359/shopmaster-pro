/**
 * The API's own log names people by id, not by mail address (27 Dec 2026).
 *
 * WHY
 *   A log is copied, pasted and shipped to places nobody planned: a failed
 *   release printed the API's last lines into a public Actions log. The id
 *   finds the same account in the admin panel and tells a stranger nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const request = require('supertest');
const app = require('../app');
const User = require('../models/User');
const Product = require('../models/Product');
const { runLowStockAlerts } = require('../jobs/lowStock');

const ID = '507f1f77bcf86cd799439011';
const EMAIL = 'asha@example.com';
const realFetch = global.fetch;
let errors;
beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  global.fetch = vi.fn(async () => ({ ok: false, status: 401, text: async () => 'Maximum credits exceeded' }));
});
afterEach(() => { global.fetch = realFetch; vi.restoreAllMocks(); });

const said = () => errors.mock.calls.flat().join(' ');

describe('a mail that could not be sent', () => {
  it('low stock: the seller by id, with the reason', async () => {
    vi.spyOn(Product, 'find').mockImplementation(() => chainableQuery([{ name: 'Ring', stock: 1, sellerId: { _id: ID, name: 'Asha', email: EMAIL } }]));
    expect((await runLowStockAlerts()).failed).toBe(1);
    expect(said()).not.toContain(EMAIL);
    expect(said()).toContain(ID);
    expect(said()).toMatch(/Maximum credits exceeded/);
  });

  it('a sign-up code: the account by id, with the reason', async () => {
    const user = { _id: ID, email: EMAIL, isVerified: false, generateOTP: () => '123456', save: vi.fn(async () => user) };
    vi.spyOn(User, 'findOne').mockImplementation(() => chainableQuery(user));
    await request(app).post('/api/auth/resend-otp').send({ email: EMAIL });
    expect(said()).not.toContain(EMAIL);
    expect(said()).toContain(ID);
    expect(said()).toMatch(/Maximum credits exceeded/);
  });
});
