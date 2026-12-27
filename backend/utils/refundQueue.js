const Order = require('../models/Order');
const orderClaim = require('./orderClaim');
const refunds = require('./refund');
const money = require('./orderMoney');
const notifier = require('./notify');

/**
 * Refunds that could not start (19 Sep 2026).
 *
 * WHAT HAPPENED
 *   The first live ₹1 test payment was cancelled by the customer an hour
 *   later and Razorpay refused the refund: "Your account does not have
 *   enough balance" - a payment is not in the merchant's balance until it
 *   settles (T+2/T+3), and refunds are paid out of that balance. Before this
 *   file the cancel was refused too: a customer with an unshipped order and
 *   an honest reason was told to "try again shortly" because the PLATFORM's
 *   balance was short. That is the customer losing for the operator's cash
 *   flow, and every new shop meets it on day one.
 *
 * WHAT HAPPENS NOW
 *   The order is cancelled as asked (stock back, seller told). The refund is
 *   marked `queued` with its amount; the customer reads "refund queued, on
 *   its way within two working days"; the admin gets one bell with
 *   Razorpay's words (add funds, or wait for settlement). Every two hours
 *   this job tries each queued refund again; the day it goes through the
 *   order moves to `processing` (the refund.processed webhook then completes
 *   it, as for any other refund) and the customer is mailed. Still queued
 *   after three days: the admin is reminded daily.
 *
 * Amazon's shape: a cancellation is never held hostage to the refund rail;
 * "refund initiated" is a separate, later message.
 */
const REMIND_AFTER_DAYS = 3;

/** Said to the admin with every queued refund: one sent by hand as well would pay the customer twice. */
const BY_ITSELF = 'It goes by itself, tried again every two hours; do not also refund it from the Razorpay dashboard.';

/** True when Razorpay's answer means "not now", not "never". */
const isBalanceError = (err) => /enough balance|insufficient/i.test(err?.error?.description || err?.message || '');
const describe = (err) => err?.error?.description || err?.message || String(err);

/** Mark an order's refund as owed but not yet raised. Saves nothing - the caller's save() carries it. */
const queue = (order, amount, err) => {
  order.refundStatus = 'queued';
  order.refundAmount = amount;
  order.refundId = null;
  order.refundQueuedAt = order.refundQueuedAt || new Date();
  order.refundLastError = String(describe(err)).slice(0, 300);
};

/** The same for part of an order: owed on the lines it is for. */
const queueLines = (order, lines, amount, err) => {
  money.stampRefund(lines, { status: 'queued' }, amount);
  order.refundQueuedAt = order.refundQueuedAt || new Date();
  order.refundLastError = String(describe(err)).slice(0, 300);
};

/**
 * Everything this order still owes: its own refund, and its queued lines. Lines
 * asked for together and never answered are asked for together again - split
 * up, they would be new refunds (utils/refund).
 */
const owedOn = async (order) => {
  const items = order.items || [];
  const owed = order.refundStatus === 'queued' ? [{ on: [order], lines: items.filter((i) => !money.isGiven(i)), whole: true, amount: order.refundAmount, tag: '' }] : [];
  let left = items.filter((i) => i.refundStatus === 'queued');
  if (!left.length) return owed;
  const add = (lines) => owed.push({ on: lines, lines, whole: false, amount: Math.round(lines.reduce((s, i) => s + (Number(i.refundAmount) || 0), 0) * 100) / 100, tag: `-${lines[0]._id}` });
  for (const row of await refunds.ledger.open(order._id)) {
    const together = left.filter((i) => row.lines.includes(String(i._id)));
    if (row.whole || !together.length || together.length !== row.lines.length) continue;
    add(together);
    left = left.filter((i) => !together.includes(i));
  }
  left.forEach((i) => add([i]));
  return owed;
};

const customerMail = (order, amount) => ({
  subject: `Refund of ₹${amount} started · ${order.orderNumber}`,
  text: `Your refund of ₹${amount} for order ${order.orderNumber} has been raised with the payment gateway. It reaches the way you paid in 5-7 working days.`,
  html: `<p>Your refund of <strong>₹${amount}</strong> for order <strong>${order.orderNumber}</strong> has been raised with the payment gateway.</p><p>It reaches the way you paid in 5-7 working days.</p>`,
});

/**
 * Try every queued refund once. Returns counts for the job log.
 * @returns {Promise<{queued:number, raised:number, waiting:number, failed:number}>}
 */
const retryQueued = async ({ now = new Date(), orderId = null } = {}) => {
  const orders = await Order.find({
    ...(orderId ? { _id: orderId } : {}),
    $or: [{ refundStatus: 'queued' }, { 'items.refundStatus': 'queued' }],
    razorpayPaymentId: { $ne: null },
  });
  let raised = 0;
  let waiting = 0;
  let failed = 0;
  for (const order of orders) {
    // Held, or left for the next pass: this job and the retry straight after a
    // payment can both be looking at the same order (utils/orderClaim).
    const held = await orderClaim.claim(order);
    if (!held) {
      waiting += 1;
      continue;
    }
    for (const { on, lines, whole, amount, tag } of await owedOn(order)) {
      let sent = null;
      try {
        sent = await refunds.raise(order, lines, amount, { whole });
        for (const x of on) Object.assign(x, { refundId: sent.id, refundStatus: sent.status, refundedAt: now });
        order.refundLastError = null;
        if (whole) order.paymentStatus = 'refunded';
        // Saved after each one: money that has gone out is written down before
        // the next is asked for, or a crash between the two would send it twice.
        await refunds.saveAfterRefund(order, sent);
        raised += 1;
        await notifier.notify({ userId: order.customerId, role: 'customer', category: 'orders', title: `Refund of ₹${amount} started`, body: `Order ${order.orderNumber} - reaches the way you paid in 5-7 working days.`, url: `/orders/${order._id}`, tag: `refund-started-${order._id}${tag}`, mail: customerMail(order, amount) }).catch(() => {});
      } catch (err) {
        // Sent but not written down: nothing more on this order in this pass.
        if (sent) {
          failed += 1;
          break;
        }
        if (isBalanceError(err)) {
          waiting += 1;
          const days = (now - new Date(order.refundQueuedAt || order.cancelledAt || now)) / 86400000;
          if (days >= REMIND_AFTER_DAYS) {
            await notifier.notifyAdmins({ category: 'orders', title: `Refund still waiting · ${order.orderNumber} · ₹${amount}`, body: `${Math.floor(days)} days in the queue. ${BY_ITSELF} Razorpay: ${describe(err)}`, url: `/admin/orders/${order._id}`, tag: `refund-waiting-${order._id}${tag}-${now.toISOString().slice(0, 10)}` }).catch(() => {});
          }
        } else {
          failed += 1;
          order.refundLastError = String(describe(err)).slice(0, 300);
          await order.save().catch(require('./quiet').quiet(`refundLastError save ${order.orderNumber}`));
          console.error('refund retry failed for', order.orderNumber, '-', describe(err));
          await notifier.notifyAdmins({ category: 'orders', title: `Refund failed · ${order.orderNumber}`, body: String(describe(err)).slice(0, 300), url: `/admin/orders/${order._id}`, tag: `refund-failed-${order._id}${tag}` }).catch(() => {});
        }
      }
    }
    await orderClaim.release(order, held).catch(require('./quiet').quiet(`refund hold ${order.orderNumber}`));
  }
  return { queued: orders.length, raised, waiting, failed };
};

/**
 * Requests nobody finished (27 Dec 2026): the answer never came or the order
 * could not be saved, and no line is queued to bring anyone back to it. Each is
 * looked up at Razorpay, never asked for again. Found: written on the lines it
 * is for, so no later cancel or return counts them again. Not there: ended.
 */
const finishOpen = async ({ now = new Date() } = {}) => {
  let written = 0;
  let open = 0;
  for (const row of await refunds.ledger.stale(new Date(now.getTime() - 10 * 60 * 1000))) {
    const order = await Order.findById(row.orderId);
    if (!order) continue;
    const lines = (order.items || []).filter((i) => row.lines.includes(String(i._id)));
    // Queued: retryQueued asks for these, with this same request.
    if (order.refundStatus === 'queued' || lines.some((i) => i.refundStatus === 'queued')) continue;
    const held = await orderClaim.claim(order);
    if (!held) {
      open += 1;
      continue;
    }
    try {
      // The list was read before the hold: somebody may have finished it since.
      const still = (await refunds.ledger.open(order._id)).find((r) => r.key === row.key);
      const sent = still && (await refunds.lookUp(still));
      if (!sent) continue;
      const known = order.refundId === sent.id || lines.some((i) => i.refundId === sent.id);
      if (!known) {
        if (row.whole) Object.assign(order, { refundId: sent.id, refundStatus: sent.status, refundAmount: sent.amount, refundedAt: now, paymentStatus: 'refunded' });
        else money.stampRefund(lines, { id: sent.id, status: sent.status, at: now }, sent.amount);
      }
      await refunds.saveAfterRefund(order, sent);
      written += 1;
      if (!known) {
        await notifier.notifyAdmins({ category: 'orders', title: `Check this order: refunded, but not closed · ${order.orderNumber} · ₹${sent.amount}`, body: `The refund for ${lines.map((i) => i.name).filter(Boolean).join(', ') || 'this order'} went out, but what was being done at that moment did not finish. Cancel or close those items on the order; no second refund is sent.`, url: `/admin/orders/${order._id}`, tag: `refund-found-${sent.id}` }).catch(() => {});
      }
    } catch (err) {
      open += 1;
      console.error('unfinished refund request still open for', order.orderNumber, '-', describe(err));
    } finally {
      await orderClaim.release(order, held).catch(require('./quiet').quiet(`refund hold ${order.orderNumber}`));
    }
  }
  return { written, open };
};

module.exports = { BY_ITSELF, queue, queueLines, retryQueued, finishOpen, isBalanceError, describe, REMIND_AFTER_DAYS };
