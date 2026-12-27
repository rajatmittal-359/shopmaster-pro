/**
 * The admin's weekly nudge, and the number it has to get right.
 *
 * WHY THIS FILE EXISTS
 *   The digest had a line reading "N payouts to release" whose number came from
 *   `Payout.countDocuments({ status: 'pending' })` - payouts already CREATED
 *   and not yet marked paid. That is a different question from the one the
 *   heading asks. Money that had cleared the return window and had no payout
 *   yet - the thing the admin actually has to act on - was counted nowhere, so
 *   a week in which nobody pressed the button reported a cheerful zero and the
 *   sellers simply waited.
 *
 *   Both numbers are worth knowing, so the digest now carries both and says
 *   which is which.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const { render, sendWeeklyDigest } = require('../jobs/weeklyDigest');

const digest = (over = {}) => ({
  since: new Date('2026-09-24'),
  orders: 0, sales: 0, take: 0, cancelledBySeller: 0, cancelledByCustomer: 0,
  returns: 0, disputesOpen: 0, pendingSellers: 0,
  payableSellers: 0, payableTotal: 0, payoutsUnpaid: 0,
  lowStock: 0, weak: 0, products: 0, newReviews: 0, newCustomers: 0,
  google: null,
  ...over,
});

describe('what the admin is told about money waiting', () => {
  it('names the rupees and the sellers, not a count of paperwork', () => {
    const { html } = render(digest({ payableSellers: 2, payableTotal: 12450 }));

    expect(html).toContain('₹12,450 ready for 2 sellers');
  });

  it('says "seller" and not "sellers" when there is one', () => {
    const { html } = render(digest({ payableSellers: 1, payableTotal: 900 }));

    expect(html).toContain('₹900 ready for 1 seller');
  });

  it('keeps the other question too, in words that cannot be confused with it', () => {
    // A payout created and never marked paid is a real thing to chase - it just
    // is not "money waiting", which is what the old heading implied.
    const { html } = render(digest({ payoutsUnpaid: 3 }));

    expect(html).toContain('3 payouts created but not marked paid');
  });

  it('says nothing about payouts in a week where nothing is owed', () => {
    const { html } = render(digest());

    expect(html).not.toContain('ready for');
    expect(html).not.toContain('not marked paid');
  });
});

/*
 * `sent` used to go up whether or not the mail left: sendSafeEmail swallows
 * every failure, so a week with the mail provider down reported "sent: 1" and
 * the Saturday run was green (27 Dec 2026).
 */
describe('whether the week was really sent', () => {
  const realFetch = global.fetch;
  let refuses;
  let admins;
  let errors;

  beforeEach(() => {
    refuses = [];
    admins = [{ _id: 'a1', email: 'one@example.com' }, { _id: 'a2', email: 'two@example.com' }];
    for (const name of ['Order', 'Product', 'Seller']) vi.spyOn(require(`../models/${name}`), 'find').mockImplementation(() => chainableQuery([]));
    for (const name of ['Order', 'Product', 'Seller', 'Payout', 'Review', 'User']) vi.spyOn(require(`../models/${name}`), 'countDocuments').mockResolvedValue(0);
    vi.spyOn(require('../models/User'), 'find').mockImplementation(() => chainableQuery(admins));
    vi.spyOn(require('../utils/google/searchConsole'), 'queries').mockResolvedValue({ ok: false });
    vi.spyOn(require('../utils/settlements'), 'weekSettlement').mockRejectedValue(new Error('not in a test'));
    errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    // The mail provider itself, so everything of ours in between is real.
    global.fetch = vi.fn(async (_, init) => {
      const to = JSON.parse(init.body).to[0].email;
      return refuses.includes(to)
        ? { ok: false, status: 401, text: async () => `Maximum credits exceeded for ${to}` }
        : { ok: true, status: 201, text: async () => '{}' };
    });
  });
  afterEach(() => { global.fetch = realFetch; vi.restoreAllMocks(); });

  it('counts the mails that went, and one bad address does not stop the rest', async () => {
    refuses = ['one@example.com'];
    expect((await sendWeeklyDigest()).sent).toBe(1);
  });

  it('fails when not one went, without putting an address in the reason', async () => {
    refuses = ['one@example.com', 'two@example.com'];
    // The reason is printed in a public Actions log (controllers/jobsController).
    const err = await sendWeeklyDigest().catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/no admin/i);
    expect(err.message).not.toContain('@');
    expect(errors.mock.calls.flat().join(' ')).toMatch(/Maximum credits exceeded/);
  });

  it('fails when there is no admin to send it to', async () => {
    admins = [];
    await expect(sendWeeklyDigest()).rejects.toThrow(/no admin/i);
  });
});
