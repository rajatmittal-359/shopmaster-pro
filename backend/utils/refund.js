/**
 * Sending money back.
 *
 * WHY THIS IS ITS OWN MODULE
 *   It used to be a `require('razorpay')` and a `new Razorpay(...)` inside the
 *   cancel function. That is unreachable from a test: the client is built at
 *   call time, so there is nothing to stand in front of, and the only way to
 *   exercise a cancellation was to really call Razorpay.
 *
 *   A refund is the single most expensive thing to get wrong here, so it has to
 *   be the easiest thing to test. As a module boundary it can be replaced the
 *   same way every other boundary in this codebase is.
 *
 * ONE REFUND, HOWEVER OFTEN IT IS ASKED FOR (27 Dec 2026)
 *   Money can leave and the news of it get lost: the answer never arrives, or
 *   the order cannot be saved after it. Asking again then paid twice, because a
 *   part refund fits inside what was paid. So `raise`, the only door:
 *
 *   1. writes the request down first (models/RefundAttempt), with a key;
 *   2. asks Razorpay with that key (X-Refund-Idempotency: a repeated key is one
 *      refund, whoever asks and however often);
 *   3. whoever comes for the same lines while a request is unfinished finishes
 *      THAT one: Razorpay's own list is read first, and only if the refund is
 *      not on it is it asked for again, with the same key. Coming for some of
 *      its lines and not others is refused: the money for all may be out.
 *
 *   A clear "no" ends a request and the next one gets a new key. Silence does not.
 */
const crypto = require('crypto');
const Razorpay = require('razorpay');

/** Razorpay's smallest refund, in rupees. Less than this is nothing to send. */
exports.MIN_REFUND = 1;

/** Longer than Razorpay needs, and well inside the hold on the order (utils/orderClaim). */
const WAIT_MS = 30 * 1000;

const client = () => {
  const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET,
  });
  razorpay.api.rq.defaults.timeout = WAIT_MS;
  return razorpay;
};

/**
 * @param {string} paymentId  the gateway's payment id
 * @param {number} amount     in RUPEES; converted to paise here so no caller
 *                            has to remember the unit
 * @param {string} key        the request's own key
 * @returns {Promise<{id: string, status: string}>}
 */
exports.refundPayment = async (paymentId, amount, key) => {
  const razorpay = client();
  // The library drops every header it does not know, so this one is set on the
  // client it sends with; refundKey.test.mjs reads what really goes out.
  razorpay.api.rq.defaults.headers['X-Refund-Idempotency'] = key;

  return razorpay.payments.refund(paymentId, {
    amount: Math.round(amount * 100),
    speed: 'normal',
    notes: { request: key },
  });
};

/** The refund Razorpay holds for this key, or null when it has none. Throws when it cannot say. */
exports.findRefund = async (paymentId, key) => {
  const list = await client().payments.fetchMultipleRefund(paymentId, { count: 100 });
  if (!Array.isArray(list?.items)) throw new Error('Razorpay did not list the refunds');
  return list.items.find((r) => r.notes?.request === key) || null;
};

/** The written requests. Through an object, so tests need no database. */
exports.ledger = {
  /** Unfinished requests of one order. */
  open: (orderId) => require('../models/RefundAttempt').find({ orderId, state: { $in: ['asking', 'raised'] } }).lean(),
  add: (row) => require('../models/RefundAttempt').create(row),
  set: (key, change) => require('../models/RefundAttempt').updateOne({ key }, { $set: change }),
  /** Unfinished for a while: nobody is on it any more. */
  stale: (before) => require('../models/RefundAttempt').find({ state: { $in: ['asking', 'raised'] }, updatedAt: { $lt: before } }).limit(50).lean(),
};

/** True when Razorpay itself said no. A timeout, a 5xx or "still working on it" is not a no. */
const refused = (err) => {
  if (err?.failed) return true;
  const code = Number(err?.statusCode);
  if (code) return code >= 400 && code < 500 && ![408, 409, 429].includes(code);
  return Boolean(err?.error?.description);
};
exports.refused = refused;

const idsOf = (lines) => lines.map((l) => String(l._id)).sort();
// There is only one "last of the money" on an order, however its lines are counted.
const sameLines = (row, ids, whole) => (row.whole && whole) || (row.lines.length === ids.length && ids.every((i) => row.lines.includes(i)));

/** True while money for this shop's lines may be out and the order does not say so: its parcel waits. */
exports.unsettled = async (orderId, items, sellerId) => {
  const theirs = items.filter((i) => String(i.sellerId?._id || i.sellerId) === String(sellerId)).map((i) => String(i._id));
  return (await exports.ledger.open(orderId)).some((r) => r.lines.some((l) => theirs.includes(l)));
};
exports.UNSETTLED = 'A refund on this order is being confirmed with Razorpay, so please do not send it yet. It is settled by itself within a few hours.';
const reasonOf = (err) => String(err?.error?.description || err?.message || err).slice(0, 300);
/** Razorpay's word for where the refund stands, in ours. */
const statusOf = (r) => (r.status === 'processed' ? 'completed' : 'processing');

/**
 * Ask for money back, once.
 *
 * @param {object} order
 * @param {object[]} lines  members of order.items the money is for
 * @param {number} amount   rupees
 * @param {{whole?: boolean}} [o] whole = the last of the order's money
 * @returns {Promise<{id: string, amount: number, status: 'processing'|'completed', key: string}>}
 *          `amount` is what was really asked, which for a resumed request is the first one's
 * @throws  see `refused`; `err.clash` when other lines are tied up with these
 */
exports.raise = async (order, lines, amount, { whole = false } = {}) => {
  const { ledger } = exports;
  const ids = idsOf(lines);
  const open = await ledger.open(order._id);
  let row = open.find((r) => sameLines(r, ids, whole));
  if (!row && open.some((r) => r.lines.some((l) => ids.includes(l)))) {
    throw Object.assign(new Error('A refund for these items is still being confirmed with Razorpay'), { clash: true });
  }

  const resumed = Boolean(row);
  if (!row) {
    row = { orderId: order._id, paymentId: order.razorpayPaymentId, key: `sm-${crypto.randomBytes(16).toString('hex')}`, lines: ids, whole, amount, state: 'asking' };
    await ledger.add(row);
  }
  if (row.amount < amount) {
    // Asked for before it became the last of the money: the rest is not in it.
    const rest = Math.round((amount - row.amount) * 100) / 100;
    setImmediate(() => require('./notify').notifyAdmins({ category: 'orders', title: `₹${rest} more is due back · ${order.orderNumber}`, body: `The refund already asked for these items is ₹${row.amount}, and ₹${amount} is due. Send the other ₹${rest} from the Razorpay dashboard.`, url: `/admin/orders/${order._id}`, tag: `refund-short-${row.key}` }).catch(() => {}));
  }
  if (row.state === 'raised') return { id: row.refundId, amount: row.amount, status: row.refundStatus || 'processing', key: row.key };

  let refund;
  if (resumed) {
    // It may have gone through all the same. Not able to look = not known.
    refund = await exports.findRefund(row.paymentId, row.key).catch((e) => { throw new Error(`Not known yet: ${reasonOf(e)}`); });
  }
  if (!refund) {
    try {
      refund = await exports.refundPayment(row.paymentId, row.amount, row.key);
    } catch (err) {
      const note = { ...(refused(err) ? { state: 'refused' } : {}), lastError: reasonOf(err) };
      // Not written? Then it stays open and is looked for next time.
      await ledger.set(row.key, note).catch((e) => console.error('refund request not updated', row.key, e.message));
      throw err;
    }
  }
  if (refund.status === 'failed') {
    // Made and failed at once, or an old one read back: nothing reached the customer.
    await ledger.set(row.key, { state: 'refused', refundId: refund.id, lastError: 'Razorpay marks this refund failed' });
    throw Object.assign(new Error('Razorpay could not deliver this refund'), { failed: true });
  }
  const status = statusOf(refund);
  // Not worth losing the refund over: the row then still says "asking", and
  // the same key brings the same refund back.
  await ledger.set(row.key, { state: 'raised', refundId: refund.id, refundStatus: status }).catch((e) => console.error('refund request not updated', row.key, e.message));
  return { id: refund.id, amount: row.amount, status, key: row.key };
};

/**
 * What became of a request nobody finished. Only looks, never asks: "asking"
 * also means "about to be asked", and the order may have moved on since.
 * @returns {Promise<{id, amount, status, key}|null>} null = nothing went out, and the request is ended
 */
exports.lookUp = async (row) => {
  const refund = row.state === 'raised' ? { id: row.refundId, status: row.refundStatus === 'completed' ? 'processed' : 'pending' } : await exports.findRefund(row.paymentId, row.key);
  if (refund && refund.status !== 'failed') return { id: refund.id, amount: row.amount, status: statusOf(refund), key: row.key };
  await exports.ledger.set(row.key, { state: 'refused', lastError: refund ? 'Razorpay marks this refund failed' : 'Razorpay has no such refund: it was never sent' });
  return null;
};

/** Save the order that now carries this refund. The admin is told if that fails: the money is out. */
exports.saveAfterRefund = async (order, sent) => {
  let saved;
  try {
    saved = await order.save();
  } catch (err) {
    console.error('REFUND SENT BUT ORDER NOT SAVED:', order.orderNumber, sent.id, err.message);
    setImmediate(() => require('./notify').notifyAdmins({ category: 'orders', title: `Refund sent but not written on the order · ${order.orderNumber} · ₹${sent.amount}`, body: `Razorpay raised refund ${sent.id}, then the order could not be saved: ${String(err.message).slice(0, 200)}. Do not send this money again by hand; the order is corrected by itself within a few hours.`, url: `/admin/orders/${order._id}`, tag: `refund-unsaved-${sent.id}` }).catch(() => {}));
    throw err;
  }
  await exports.ledger.set(sent.key, { state: 'written' }).catch((e) => console.error('refund request not closed', sent.key, e.message));
  return saved;
};
