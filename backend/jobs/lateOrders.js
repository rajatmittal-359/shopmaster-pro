const Order = require('../models/Order');
const Seller = require('../models/Seller');
const Notification = require('../models/Notification');
const notifier = require('../utils/notify');
const { frontendUrl } = require('../utils/appUrl');
const { nextStep, unsentFilter, cancelAfter, lastDay, dayNo, isOurDelay, WAITING } = require('../utils/lateDispatch');
const { cancelOrderFor } = require('../utils/cancelOrder');

/**
 * Every morning: the orders nobody has sent (utils/lateDispatch has the days
 * and the reasons).
 *
 * The mark on the parcel is written BEFORE its message goes out, with one write
 * that lands once. A server that stops between the two loses a message; the
 * other way round every restart would send it again.
 *
 * It returns numbers only: the caller prints them into a public log.
 */
const MARK = { unread: 'unreadAt', remind: 'remindedAt', late: 'lateAt' };
const COUNT = { unread: 'unread', remind: 'reminded', late: 'late', warn: 'warned', ours: 'ours', cancel: 'cancelled' };

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const dateOf = (d) => new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const mail = (subject, lines, path, label) => {
  const href = `${frontendUrl()}${path}`;
  return {
    subject,
    text: `${lines.join('\n\n')}\n\n${label}: ${href}`,
    html: `<div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;max-width:520px;color:#111">${lines.map((l) => `<p style="font-size:15px;line-height:1.5">${esc(l)}</p>`).join('')}<p><a href="${esc(href)}">${esc(label)}</a></p></div>`,
  };
};

/** True for the one run whose write landed, and only while the shop still has the parcel. */
const mark = async (order, parcel, field, value, status = { $in: WAITING }) => {
  const r = await Order.updateOne(
    { _id: order._id, fulfilments: { $elemMatch: { sellerId: parcel.sellerId, status, [`lateNotices.${field}`]: parcel.lateNotices?.[field] || null } } },
    { $set: { [`fulfilments.$[mine].lateNotices.${field}`]: value } },
    // A note about the order is not a change to it: a cancel holding this copy must still go through.
    { arrayFilters: [{ 'mine.sellerId': parcel.sellerId }], timestamps: false }
  );
  return r.modifiedCount > 0;
};

const say = (order, parcel, shop, now) => {
  const ref = order.orderNumber || String(order._id).slice(-6);
  const items = (order.items || []).filter((i) => String(i.sellerId) === String(parcel.sellerId) && i.status !== 'cancelled').map((i) => i.name).filter(Boolean);
  const what = items.length > 1 ? `${items[0]} +${items.length - 1} more` : items[0] || 'the order';
  const name = shop?.businessName || 'the shop';
  const phone = shop?.pickupAddress?.phone || shop?.application?.phone || '';
  const call = phone ? `Phone ${name}: ${phone}.` : `No phone number is saved for ${name}.`;
  const limit = cancelAfter();
  const ends = lastDay(parcel, now);
  // The day itself, not the midnight that closes it.
  const endsOn = dateOf(ends.getTime() - 1000);
  // The customer hears first, the shop's warning is tomorrow at the earliest: count from there, so both read one day.
  const endsForCustomer = dateOf(lastDay(parcel, now.getTime() + 24 * 60 * 60 * 1000).getTime() - 1000);
  // Our empty wallet, not the shop: it is not told off, and no cancel is promised that will not come.
  const ours = isOurDelay(parcel);
  const paidOnline = order.paymentMethod !== 'cod';
  const stuck = parcel.bookingFailedReason ? ` The last courier booking failed: ${parcel.bookingFailedReason}` : '';
  const customerId = order.customerId?._id || order.customerId;

  const seller = (step, title, lines) => notifier.notify({ userId: parcel.sellerId, role: 'seller', category: 'orders', title: `${title} · ${ref}`, body: lines.join(' '), url: `/seller/orders/${order._id}`, tag: `late-${step}-${order._id}`, mail: mail(`${title} · ${ref}`, [what, ...lines], `/seller/orders/${order._id}`, 'Open the order') });
  const customer = (step, title, lines) => notifier.notify({ userId: customerId, role: 'customer', category: 'orders', title: `${title} · ${ref}`, body: lines.join(' '), url: `/orders/${order._id}`, tag: `late-${step}-${order._id}-${parcel.sellerId}`, mail: mail(`${title} · ${ref}`, [what, ...lines], `/orders/${order._id}`, 'Open your order') });
  const admin = (step, title, lines) => notifier.notifyAdmins({ category: 'orders', title: `${title} · ${ref}`, body: lines.join(' '), url: `/admin/orders/${order._id}`, tag: `late-${step}-a-${order._id}-${parcel.sellerId}`, mail: mail(`${title} · ${ref}`, [`${what} · ${name}`, ...lines], `/admin/orders/${order._id}`, 'Open the order') });

  return {
    unread: () => [admin('unread', 'New order not opened yet', [`${name} has not opened this order for a day. It has to be sent by ${dateOf(parcel.dispatchBy)}.`, call])],
    remind: () => [seller('remind', `Send this order ${dayNo(parcel.dispatchBy) === dayNo(now) ? 'today' : 'by tomorrow'}`, [`It has to be with the courier by ${dateOf(parcel.dispatchBy)}. Pack it and press "Book courier" on the order page.`])],
    late: () => [
      seller('late', ours ? 'This order is waiting for our courier' : 'This order is late, please send it today', [`It had to be with the courier by ${dateOf(parcel.dispatchBy)}. ${ours ? 'The courier could not be booked because of a problem on our side, not yours. We are on it; press "Book courier" again tomorrow.' : 'The customer has been told it is late.'}`]),
      customer('late', 'Your order is late, we are sorry', [
        `It should have been sent by ${dateOf(parcel.dispatchBy)} and has not been. ${ours ? 'The courier booking failed on our side, and we are on it.' : 'We have reminded the shop.'}`,
        `You can wait, or cancel it on the order page${paidOnline ? ' and get your money back' : '; nothing has been charged'}.`,
        ...(limit && !ours ? [`If it is not sent by ${endsForCustomer}, we cancel it for you${paidOnline ? ' and refund you' : ''}.`] : []),
      ]),
      admin('late', 'Order not sent in time', [`${name} had to send it by ${dateOf(parcel.dispatchBy)}. The shop and the customer have been told.${stuck}`, call]),
    ],
    /** Resolves to the date the shop now knows, or null when nothing reached it. */
    warn: async () => {
      const heard = await seller('warn', limit ? 'Last days to send this order' : 'This order is still not sent', [limit ? `If it is not with the courier by the end of ${endsOn}, it is cancelled${paidOnline ? ' and the customer gets their money back' : ''}.` : `It had to be sent by ${dateOf(parcel.dispatchBy)}. Please send it today or write to us.`]);
      const reached = Boolean(heard?.inApp || heard?.pushed || heard?.mailed);
      await admin('warn', 'Please phone the shop', [`${name} has still not sent this order.${limit && reached ? ` It is cancelled by itself after ${endsOn}.` : ''}${reached ? '' : ' Our warning did not reach the shop; it is sent again tomorrow.'} You can also book the courier for them from the order.${stuck}`, call]);
      return limit && reached ? ends : null;
    },
    ours: () => [admin(`ours-${dayNo(now)}`, 'Late because of our courier wallet', [`${name} tried to send this order and the courier refused: ${parcel.bookingFailedReason || 'the wallet is empty'}. Top the wallet up, then book it from the order. It is not cancelled by itself.`])],
    cancelled: ({ refundQueued }) => [admin('cancelled', 'Cancelled: the shop never sent it', [`${name} did not send this order, so it was cancelled${paidOnline ? (refundQueued ? '. The refund is queued and goes out by itself' : ' and the refund raised') : ''}. If this shop cannot send orders at the moment, pause it: Sellers, then Suspend.`, call])],
    stuck: (why) => [admin('stuck', 'Late order could not be cancelled', [`It is past its last day and cancelling it did not work: ${why} It is tried again tomorrow.`, call])],
  };
};

/** `dry`: count what would be done, and do nothing. For the first run on a live shop. */
const runLateOrders = async ({ now = new Date(), dry = false } = {}) => {
  const out = { checked: 0, unread: 0, reminded: 0, late: 0, warned: 0, ours: 0, cancelled: 0, failed: 0 };
  const orders = await Order.find(unsentFilter()).sort({ createdAt: 1 }).limit(500);
  const sellerIds = [...new Set(orders.flatMap((o) => o.fulfilments.map((f) => String(f.sellerId))))];
  const shops = new Map((await Seller.find({ userId: { $in: sellerIds } }).select('userId businessName pickupAddress.phone application.phone').lean()).map((s) => [String(s.userId), s]));

  for (const order of orders) {
    for (const parcel of order.fulfilments) {
      out.checked += 1;
      try {
        const step = nextStep(order, parcel, now);
        if (!step) continue;
        if (dry) {
          out[COUNT[step]] += 1;
          continue;
        }
        const words = say(order, parcel, shops.get(String(parcel.sellerId)), now);

        if (step === 'cancel') {
          const done = await cancelOrderFor(order, { by: 'platform', actorId: null, sellerId: parcel.sellerId, reason: 'The shop did not send it in time. We are sorry.' });
          if (!done.ok) {
            // Somebody is at it this very moment, perhaps a second run of this job. Tomorrow looks again.
            if (done.busy) continue;
            // Refused because it has moved since the list was read? Then all is well.
            const fresh = await Order.findById(order._id);
            const theirs = (fresh?.fulfilments || []).find((f) => String(f.sellerId) === String(parcel.sellerId));
            if (!theirs || nextStep(fresh, theirs, now) !== 'cancel') continue;
            out.failed += 1;
            await Promise.all(words.stuck(done.message));
            continue;
          }
          await mark(order, parcel, 'cancelledAt', now, 'cancelled');
          await Promise.all(words.cancelled(done));
        } else if (step === 'ours') {
          await Promise.all(words.ours());
        } else if (step === 'warn') {
          if (!(await mark(order, parcel, 'warnedAt', now))) continue;
          const until = await words.warn();
          // Not written, or nobody reached: warned again tomorrow, and no cancel before that.
          if (until) await mark(order, parcel, 'cancelOn', until);
        } else {
          // Read it already? Then the shop knows; nothing to tell anybody.
          if (step === 'unread' && !(await Notification.exists({ userId: parcel.sellerId, tag: `order-${order._id}`, readAt: null }))) continue;
          if (!(await mark(order, parcel, MARK[step], now))) continue;
          await Promise.all(words[step]());
        }
        out[COUNT[step]] += 1;
      } catch (err) {
        out.failed += 1;
        console.error('late order step failed for', order.orderNumber || String(order._id), '-', err.message);
      }
    }
  }
  return out;
};

module.exports = { runLateOrders };
