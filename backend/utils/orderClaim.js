const Order = require('../models/Order');

/**
 * One hand on an order's money at a time (27 Dec 2026).
 *
 * WHY
 *   Every road that gives money back asks Razorpay first and saves the order
 *   after - on purpose, see utils/cancelOrder. Between the two sit a few
 *   seconds in which a second request, holding the same order as it was, asked
 *   for the same money again. A double tap was enough.
 *
 * HOW
 *   The database picks the winner with one write. It lands only if the copy in
 *   hand is still the latest (`updatedAt` has not moved) and nobody else holds
 *   the order - so a loser is never merely late, it is told to look again. The
 *   hold is let go at the end, and lapses by itself after five minutes in case
 *   the server stopped halfway. Booking a courier respects it too.
 *
 *   A copy somebody saved a moment ago looks "latest" and may still carry old
 *   parcels (the tracking job reads forty orders, then asks the courier about
 *   each). Work that starts from such a copy reads the order again once it has
 *   the hold: `fresh`.
 */
const HOLD_MS = 5 * 60 * 1000;

/** The part of a filter that says "nobody is moving money on this order". */
const free = (now = Date.now()) => ({ $or: [{ moneyStartedAt: null }, { moneyStartedAt: { $lt: new Date(now - HOLD_MS) } }] });

/** @returns {Promise<Date|null>} the hold's own stamp, or null for a loser */
const claim = async (order) => {
  const at = new Date();
  const won = await Order.updateOne(
    { _id: order._id, ...(order.updatedAt ? { updatedAt: order.updatedAt } : {}), ...free() },
    { $set: { moneyStartedAt: at } },
    // Taking the order in hand is not a change to it; the save that follows is.
    { timestamps: false }
  );
  return won.matchedCount ? at : null;
};

/** Only our own hold: one that outlived its five minutes may be somebody else's by now. */
const release = (order, at) => Order.updateOne({ _id: order._id, moneyStartedAt: at }, { $set: { moneyStartedAt: null } }, { timestamps: false });

/** The order as it is stored now. */
const fresh = (order) => Order.findById(order._id);

/**
 * A payment can land while its unpaid order is being cancelled: the cancel read
 * "nothing paid", the payment read "still open". Asked after the cancel is
 * saved; one write marks the money as owed back.
 * @returns {Promise<boolean>} true when it had been paid
 */
const paidMeanwhile = async (order, amount) => {
  const r = await Order.updateOne(
    { _id: order._id, status: 'cancelled', paymentStatus: 'paid', razorpayPaymentId: { $ne: null }, refundStatus: null },
    { $set: { refundStatus: 'queued', refundAmount: amount, refundQueuedAt: new Date() } }
  );
  return Boolean(r.modifiedCount);
};

/** `busy`: nothing is wrong, somebody is at it this moment. For a job that would otherwise raise an alarm. */
const BUSY = { ok: false, busy: true, status: 409, message: 'This order has just changed, or somebody is working on it right now. Reload the page and try again.' };

/** Run `work` holding the order. A loser gets BUSY and nothing is done. */
const withClaim = async (order, work) => {
  // Through the module, so the test suite can stand in front of the database.
  const at = await module.exports.claim(order);
  if (!at) return BUSY;
  try {
    return await work();
  } finally {
    await module.exports.release(order, at).catch((err) => console.error('order hold not released (it lapses in five minutes):', String(order._id), err.message));
  }
};

/** How long the courier's news waits before it asks for a held order again. */
const RETRY_MS = 1500;

module.exports = { withClaim, claim, release, fresh, paidMeanwhile, RETRY_MS, realClaim: claim, realRelease: release, free, BUSY };
