/**
 * A parcel nobody has sent.
 *
 * The admin's queue knew disputes, returns and failed bookings, and had no rule
 * for a seller who simply never opened the order.
 *
 * The filter is run here by sift (the matcher Mongoose itself ships with), not
 * compared as text, so what is tested is which orders it picks.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const siftModule = require('sift');
const sift = siftModule.default || siftModule;
const { lateOrdersFilter, daysLate } = require('../utils/lateDispatch');

const NOW = new Date('2026-12-27T06:00:00Z');
const day = (n) => new Date(NOW.getTime() - n * 86400000);

const order = (over = {}, parcel = {}) => ({
  status: 'pending',
  paymentMethod: 'cod',
  paymentStatus: 'pending',
  createdAt: day(16),
  fulfilments: [{ status: 'pending', dispatchBy: day(13), ...parcel }],
  ...over,
});
const picked = (o) => sift(lateOrdersFilter(NOW))(o);

describe('which orders are late', () => {
  it('picks a cash order whose dispatch date has passed', () => {
    expect(picked(order())).toBe(true);
    expect(picked(order({}, { status: 'processing' }))).toBe(true);
  });

  it('leaves an order that still has time', () => {
    expect(picked(order({}, { dispatchBy: day(-1) }))).toBe(false);
  });

  it('leaves a parcel that has gone, or was called off', () => {
    for (const status of ['shipped', 'delivered', 'cancelled', 'returned']) {
      expect(picked(order({}, { status }))).toBe(false);
    }
  });

  it('leaves an online order nobody paid for, and picks a paid one', () => {
    expect(picked(order({ paymentMethod: 'razorpay' }))).toBe(false);
    expect(picked(order({ paymentMethod: 'razorpay', paymentStatus: 'paid' }))).toBe(true);
  });

  it('picks a split order when only one of its parcels is late', () => {
    const o = order();
    o.fulfilments.unshift({ status: 'shipped', dispatchBy: day(13) });
    expect(picked(o)).toBe(true);
  });

  it('does not join one parcel\'s status to another parcel\'s date', () => {
    const o = order({}, { dispatchBy: day(-2) });
    o.fulfilments.unshift({ status: 'shipped', dispatchBy: day(13) });
    expect(picked(o)).toBe(false);
  });
});

describe('how late a parcel is', () => {
  it('counts whole days past the dispatch date', () => {
    expect(daysLate(order(), order().fulfilments[0], NOW)).toBe(13);
  });

  it('is 0 on the first day past it, and null when it is not late', () => {
    expect(daysLate(order(), { status: 'pending', dispatchBy: day(0.2) }, NOW)).toBe(0);
    expect(daysLate(order(), { status: 'pending', dispatchBy: day(-1) }, NOW)).toBe(null);
    expect(daysLate(order(), { status: 'shipped', dispatchBy: day(13) }, NOW)).toBe(null);
    expect(daysLate(order(), { status: 'pending', dispatchBy: null }, NOW)).toBe(null);
    expect(daysLate(order({ paymentMethod: 'razorpay' }), order().fulfilments[0], NOW)).toBe(null);
  });
});
