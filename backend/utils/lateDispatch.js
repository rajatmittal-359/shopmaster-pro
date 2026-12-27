/**
 * Parcels nobody has sent.
 *
 * Every parcel carries the date it must be with the courier by (utils/dispatch).
 * The seller's queue turned it red once passed and nothing else ever read it, so
 * a shop that did not open its panel left the customer waiting with nobody told,
 * while the admin's own queue said "Nothing is waiting on you".
 *
 * An online order nobody paid for is an abandoned checkout, not a late parcel.
 * Nor is an exchange waiting for its second parcel: the first one was sent, and
 * it has its own button and its own place in the queue.
 *
 * WHAT HAPPENS TO THEM (27 Dec 2026, jobs/lateOrders runs it every morning)
 *   One day before    the shop is reminded.
 *   Date passed       the shop, the customer (wait, or cancel) and the admin.
 *   3 days to go      the shop is told the last day; the admin is asked to phone.
 *   the morning after that day   cancelled by the platform, money back. The day
 *                     is cancelLateAfterDays (rulebook, 0 = never) after the date.
 *   Amazon, Flipkart and Meesho all cancel an unsent order by themselves; what
 *   is ours is the warning, because the shops here are small and family-run. So
 *   the last step needs a warning that REACHED the shop and named the day:
 *   `cancelOn` is written only then, and without it they are warned again. That
 *   always leaves three clear days, also when this job was away for a week or
 *   the rule was switched on later.
 *
 *   A parcel that waits because OUR courier wallet was empty is our delay: it is
 *   never cancelled for it, nor counted against the shop.
 */
const rules = require('../config/sellerRules');
const { hasCourier } = require('./deliveryTruth');

const DAY = 24 * 60 * 60 * 1000;

/** The calendar day in India, as a number: "by Friday" means until Friday is over. */
const IST = 5.5 * 60 * 60 * 1000;
const dayNo = (t) => Math.floor((new Date(t).getTime() + IST) / DAY);
/** The moment that calendar day is over. */
const endOf = (n) => new Date((n + 1) * DAY - IST);

/** Not with a courier yet. */
const WAITING = ['pending', 'processing'];

/** Days between the last warning and the end. */
const WARN_DAYS = 3;

/** Orders somebody means to pay for, or has. */
const wanted = () => ({ $or: [{ paymentMethod: 'cod' }, { paymentStatus: 'paid' }] });

/** Mongo filter: orders with at least one parcel past its dispatch date. */
const lateOrdersFilter = (now = new Date()) => ({
  ...wanted(),
  fulfilments: { $elemMatch: { status: { $in: WAITING }, replacementStage: { $ne: 'due' }, dispatchBy: { $ne: null, $lt: now } } },
});

/** Mongo filter: orders with a parcel the shop still has. */
const unsentFilter = () => ({
  ...wanted(),
  fulfilments: { $elemMatch: { status: { $in: WAITING }, replacementStage: { $ne: 'due' }, dispatchBy: { $ne: null } } },
});

/** With the shop, and ours to count: paid for or cash, and not an exchange. */
const isUnsent = (order, parcel) =>
  (order.paymentMethod === 'cod' || order.paymentStatus === 'paid') &&
  Boolean(parcel?.dispatchBy) &&
  WAITING.includes(parcel.status) &&
  parcel.replacementStage !== 'due';

/** Whole days one parcel is past its date; 0 on the first day, null when it is not late. */
const daysLate = (order, parcel, now = new Date()) => {
  if (!isUnsent(order, parcel)) return null;
  const late = now - new Date(parcel.dispatchBy);
  return late > 0 ? Math.floor(late / DAY) : null;
};

/** How many days late an order is cancelled by itself; 0 = never. */
const cancelAfter = () => Math.max(0, Number(rules.cancelLateAfterDays) || 0);

/** The last day to send it, as told to everybody: never fewer than WARN_DAYS from now. */
const lastDay = (parcel, now) => endOf(Math.max(dayNo(parcel.dispatchBy) + cancelAfter(), dayNo(now) + WARN_DAYS));

/** It was tried, and the courier refused because our prepaid wallet was empty. */
const isOurDelay = (parcel) => parcel?.bookingFailedKind === 'wallet';

/**
 * What this parcel needs today: 'unread' | 'remind' | 'late' | 'warn' | 'ours' | 'cancel' | null.
 * One step at a time, each once - what was done is kept on `parcel.lateNotices`.
 */
const nextStep = (order, parcel, now = new Date()) => {
  if (!isUnsent(order, parcel) || hasCourier(order, parcel)) return null;
  const done = parcel.lateNotices || {};
  const days = dayNo(now) - dayNo(parcel.dispatchBy);
  const limit = cancelAfter();

  if (now < new Date(parcel.dispatchBy)) {
    if (days >= -1 && !done.remindedAt) return 'remind';
    if (parcel.status === 'pending' && !done.unreadAt && now - new Date(order.createdAt) >= DAY) return 'unread';
    return null;
  }
  if (!done.lateAt) return 'late';
  if (days < Math.max(0, (limit || 7) - WARN_DAYS)) return null;
  if (isOurDelay(parcel)) return 'ours';
  if (!limit) return done.warnedAt ? null : 'warn';
  if (!done.cancelOn) return 'warn';
  return now >= new Date(done.cancelOn) ? 'cancel' : null;
};

module.exports = { WAITING, WARN_DAYS, dayNo, lastDay, isOurDelay, lateOrdersFilter, unsentFilter, daysLate, nextStep, cancelAfter };
