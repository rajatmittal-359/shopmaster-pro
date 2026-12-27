// Module object, not destructured: a destructured import captures the function
// at load time, which makes it impossible to stand in front of - the same
// late-binding note that already sits on the Shiprocket import.
const inventory = require('../controllers/inventoryController');
const refunds = require('./refund');
const money = require('./orderMoney');
const truth = require('./deliveryTruth');

/** How long a booking holds its parcel (utils/bookParcel); after this the server is taken to have stopped. */
const BOOKING_HOLD_MS = 5 * 60 * 1000;

/**
 * Cancelling an order, whoever is doing it.
 *
 * WHY THIS IS SHARED
 *   Only the CUSTOMER could cancel. A seller who found an item out of stock had
 *   no way to say so - their only button cancelled the courier booking, which
 *   leaves a paid order sitting there forever. An admin had nothing at all, and
 *   no orders screen to do it from.
 *
 *   Every marketplace lets all three cancel, and for good reasons that are not
 *   interchangeable: a customer changed their mind, a seller cannot supply, the
 *   platform stepped in because the seller never dispatched. Writing that three
 *   times would give three subtly different refunds, which is how money goes
 *   missing.
 *
 * THE ORDER OF OPERATIONS MATTERS
 *   The refund is attempted BEFORE anything is marked cancelled, and a failed
 *   refund aborts the whole thing. The alternative - cancel first, refund after
 *   - produces an order that says "cancelled" while the customer's money is
 *   still gone, and nothing left in the system to retry from.
 */

/** Only these can still be stopped; a shipped parcel is a return, not a cancel. */
const CANCELLABLE = ['pending', 'processing'];

/**
 * Whether this line is still with its shop.
 *
 * The order's own status is that of its SLOWEST parcel, so an order with one
 * parcel delivered and one not packed reads 'pending' - and cancelling "the
 * order" refunded and restocked the delivered goods too, which the customer
 * kept. The question belongs to the parcel, not the order.
 */
const stillWithShop = (order, item) => {
  const parcel = (order.fulfilments || []).find((f) => String(f.sellerId) === String(item.sellerId));
  return !parcel || CANCELLABLE.includes(parcel.status);
};

/**
 * @param {object} order    a Mongoose order document (not lean)
 * @param {object} opts
 * @param {'customer'|'seller'|'admin'|'platform'} opts.by  who is cancelling
 * @param {string} opts.actorId    the user id, for the inventory audit trail
 * @param {string} [opts.reason]   free text, kept on the order
 * @param {string} [opts.sellerId] when a SELLER cancels: only their own lines
 * @param {string} [opts.itemId]   when a CUSTOMER cancels one line: only that one
 * @returns {Promise<{ok: boolean, status?: number, message: string}>}
 */
// A reason typed by a seller or a customer and a product name typed by a seller
// go into HTML mail: text, never markup.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The words each side reads after a cancellation - see cancelOrderFor. */
const tellEveryone = async (order, { by, sellerId, affected, refundAmount, refundQueued, reason }) => {
  const notifier = require('./notify');
  const ref = esc(order.orderNumber || String(order._id).slice(-6));
  const names = affected.map((i) => i.name).filter(Boolean).map(esc);
  const what = names.length > 1 ? `${names[0]} +${names.length - 1} more` : names[0] || 'your order';
  const paidOnline = order.paymentMethod === 'razorpay' && ['paid', 'refunded'].includes(order.paymentStatus);
  const money = `₹${Number(refundAmount || 0).toLocaleString('en-IN')}`;
  const refundLine = !paidOnline
    ? 'Nothing was charged.'
    : refundQueued
      ? `Your refund of ${money} is queued and goes out within two working days; we mail you the moment it is raised.`
      : `Your refund of ${money} has been raised and reaches the way you paid in 5-7 working days.`;
  const who = { seller: 'the seller', admin: 'ShopMaster Pro', platform: 'ShopMaster Pro' }[by] || 'the seller';
  const why = reason ? ` Reason: ${esc(String(reason).replace(/^"|"$/g, ''))}` : '';
  const customerId = order.customerId?._id || order.customerId;

  if (by === 'customer') {
    // Their own action: a confirmation, and the seller(s) told the stock is back.
    await notifier.notify({ userId: customerId, role: 'customer', category: 'orders', title: `Cancelled · ${ref}`, body: `${what}. ${refundLine}`, url: `/orders/${order._id}`, tag: `cancelled-${order._id}`, mail: { subject: `Cancelled · ${ref} · ShopMaster Pro`, text: `Your order ${ref} (${what}) is cancelled as you asked. ${refundLine}`, html: `<p>Your order <strong>${ref}</strong> (${what}) is cancelled as you asked.</p><p>${refundLine}</p>` } });
    const sellers = [...new Set(affected.map((i) => String(i.sellerId)))];
    for (const sid of sellers) {
      await notifier.notify({ userId: sid, role: 'seller', category: 'orders', title: `Customer cancelled · ${ref}`, body: `${what}.${why} Stock is counted back in; nothing to pack.`, url: `/seller/orders/${order._id}`, tag: `cancelled-seller-${order._id}-${sid}`, mail: { subject: `Customer cancelled · ${ref}`, text: `The customer cancelled ${ref} (${what}).${why} Stock is counted back in; nothing to pack.`, html: `<p>The customer cancelled <strong>${ref}</strong> (${what}).${why}</p><p>Stock is counted back in; nothing to pack.</p>` } });
    }
    return;
  }
  // Cancelled ON the customer: they read who, why and where the money is.
  await notifier.notify({ userId: customerId, role: 'customer', category: 'orders', title: `Cancelled by ${who} · ${ref}`, body: `${what}.${why} ${refundLine}`, url: `/orders/${order._id}`, tag: `cancelled-${order._id}`, mail: { subject: `Your order ${ref} was cancelled · ShopMaster Pro`, text: `${what} on order ${ref} was cancelled by ${who}.${why}

${refundLine}

We are sorry about this. If you need anything, reply to this mail.`, html: `<p><strong>${what}</strong> on order <strong>${ref}</strong> was cancelled by ${who}.${why}</p><p>${refundLine}</p><p>We are sorry about this. If you need anything, reply to this mail.</p>` } });
  /*
   * Every shop whose lines were called off, not only a named one: the admin's
   * dialog promises "every seller on it is told", and an admin cancel never
   * names a seller - so nobody was, and the shop went on packing.
   */
  if (by === 'admin' || by === 'platform') {
    for (const sid of [...new Set(affected.map((i) => String(i.sellerId)))]) {
      const theirs = affected.filter((i) => String(i.sellerId) === sid).map((i) => esc(i.name)).filter(Boolean).join(', ');
      await notifier.notify({ userId: sid, role: 'seller', category: 'orders', title: `Cancelled by ShopMaster Pro · ${ref}`, body: `${theirs}.${why} Please do not pack it.`, url: `/seller/orders/${order._id}`, tag: `cancelled-seller-${order._id}-${sid}`, mail: { subject: `Cancelled by ShopMaster Pro · ${ref}`, text: `${theirs} on order ${ref} was cancelled by ShopMaster Pro.${why} Please do not pack it.`, html: `<p><strong>${theirs}</strong> on order <strong>${ref}</strong> was cancelled by ShopMaster Pro.${why}</p><p>Please do not pack it.</p>` } });
    }
  }
};

/** Held for the length of the work, so the same order is never refunded twice at once. */
const cancelOrderFor = (order, opts) => require('./orderClaim').withClaim(order, () => cancelHeldOrder(order, opts));

const cancelHeldOrder = async (order, { by, actorId, reason, sellerId, itemId }) => {
  if (!CANCELLABLE.includes(order.status)) {
    return {
      ok: false,
      status: 400,
      message:
        order.status === 'cancelled'
          ? 'This order is already cancelled'
          : `An order that is ${order.status} cannot be cancelled`,
    };
  }

  // COD that has been collected is money already taken at the door. There is
  // nothing to refund through us, so it has to be a return.
  if (order.paymentMethod === 'cod' && order.paymentStatus === 'paid') {
    return {
      ok: false,
      status: 400,
      message:
        'This COD order has been delivered and the cash collected, so it cannot be cancelled. Use a return instead.',
    };
  }

  /** The lines this actor is allowed to cancel. */
  const mine = (item) =>
    (!sellerId || String(item.sellerId) === String(sellerId)) && (!itemId || String(item._id) === String(itemId));

  const affected = order.items.filter((i) => i.status === 'active' && mine(i) && stillWithShop(order, i));
  if (!affected.length) {
    return { ok: false, status: 400, message: 'Nothing left to cancel here' };
  }

  // The courier is being booked this second: that call takes a while, and a
  // refund given now would be for a parcel that then leaves.
  const parcelOf = (sid) => (order.fulfilments || []).find((f) => String(f.sellerId) === String(sid));
  if (affected.some((i) => Date.now() - new Date(parcelOf(i.sellerId)?.bookingStartedAt || 0).getTime() < BOOKING_HOLD_MS)) {
    return { ok: false, busy: true, status: 409, message: 'The shop is handing this to the courier right now. Please try again in a few minutes.' };
  }

  // A seller cancelling their part of a shared basket must not refund the whole
  // basket - the rest of it is still being delivered by someone else. The same
  // holds for anybody when another shop's part has already left.
  const isPartial = affected.length < order.items.filter((i) => i.status === 'active').length;

  // The amount the payment window asks for was fixed when it opened, so taking
  // one item off now would have the customer pay for it all the same.
  if (isPartial && order.paymentMethod === 'razorpay' && order.paymentStatus === 'pending') {
    return { ok: false, status: 400, message: 'This order is not paid for yet, so it can only be cancelled as a whole.' };
  }

  // Without the ones whose money is already back (utils/orderMoney).
  const owing = affected.filter((i) => !money.isGiven(i));
  let refundAmount = money.refundFor(order, owing);
  const last = money.isLast(order, owing);
  let refundQueued = false;
  let sent = null;

  // ---- refund first, and abort if it fails --------------------------------
  // A line its coupon paid for in full has nothing to send, and Razorpay
  // answers a request for ₹0 with an error.
  if (order.paymentStatus === 'paid' && order.paymentMethod === 'razorpay' && refundAmount >= refunds.MIN_REFUND) {
    if (!order.razorpayPaymentId) {
      return {
        ok: false,
        status: 500,
        message:
          'This order is marked paid but carries no payment reference, so a refund cannot be raised. Please check it by hand before cancelling.',
      };
    }

    try {
      // Called through the module object, not a destructured reference, so the
      // gateway stays a replaceable boundary - see utils/refund.js.
      sent = await refunds.raise(order, owing, refundAmount, { whole: last });
      refundAmount = sent.amount;

      order.refundId = sent.id;
      order.refundStatus = sent.status;
      order.refundAmount = refundAmount;
      order.refundedAt = new Date();
      // Only the last of the money settles the payment. Before that the rest of
      // the basket is still paid for.
      if (last) order.paymentStatus = 'refunded';
      // The order keeps the latest refund; the lines keep each their own, so a
      // second partial refund cannot hide the first (the webhook reads both).
      else money.stampRefund(owing, { id: sent.id, status: sent.status, at: order.refundedAt }, refundAmount);
    } catch (refundErr) {
      if (refundErr.clash) return { ok: false, status: 409, message: 'A refund on this order is still being confirmed with Razorpay. Nothing has been changed; please try again in a few hours.' };
      /*
       * The gateway would not raise the refund. Until 19 Sep 2026 this refused
       * the cancellation too - and the first live test showed why that was
       * wrong: Razorpay answers "not enough balance" for every refund until the
       * first settlements land, so on day one no customer could cancel an
       * unshipped order. The cancel now goes through and the refund is owed:
       * marked `queued`, retried every two hours (utils/refundQueue), the admin
       * told in Razorpay's own words. Only a SELLER's partial cancel keeps the
       * old refusal: the seller can press again tomorrow, the customer should
       * not have to. A customer's or the platform's part is owed on its lines.
       *
       * (The SDK rejects with { error: { description } } and no .message -
       * logging .message alone printed "undefined".)
       */
      const rq = require('./refundQueue');
      const why = rq.describe(refundErr);
      console.error('Refund could not start for order', order.orderNumber, '-', why);
      // Only a clear no: after silence the money may be out, so "left alone"
      // would be a guess. That one is queued.
      if (isPartial && by === 'seller' && refunds.refused(refundErr)) {
        return { ok: false, status: 500, message: 'The refund could not be started, so the order has been left alone. Your payment is safe - please try again shortly.' };
      }
      // A part is owed on its own lines: the order's one refund field is for the
      // last of the money, and a second part would have overwritten the first.
      if (!last) rq.queueLines(order, owing, refundAmount, refundErr);
      else rq.queue(order, refundAmount, refundErr);
      refundQueued = true;
      setImmediate(() => require('./notify').notifyAdmins({ category: 'orders', title: `Refund queued · ${order.orderNumber} · ₹${refundAmount}`, body: `Cancelled; the refund could not be raised yet. ${require('./refundQueue').BY_ITSELF} Razorpay: ${String(why).slice(0, 220)}`, url: `/admin/orders/${order._id}`, tag: `refund-queued-${order._id}` }).catch(() => {}));
    }
  }

  // ---- now it is safe to cancel -------------------------------------------
  // The code comes back with the whole order, not with one item of it.
  if (!isPartial) await releaseCouponUse(order);

  let restock = money.tookStock(order);
  // Held, never sold: let go of the hold while the lines still read active.
  if (!restock) await require('./reservation').releaseReservation(order);

  for (const item of affected) item.status = 'cancelled';

  // order.status is DERIVED from the fulfilments on save, so these are what to
  // set - writing order.status directly would simply be overwritten.
  (order.fulfilments || []).forEach((f) => {
    if (!CANCELLABLE.includes(f.status)) return;
    // A shop with a line still to send still has a parcel to send.
    if (order.items.some((i) => String(i.sellerId) === String(f.sellerId) && i.status !== 'cancelled')) return;
    f.status = 'cancelled';
    // A shipment made but never given a courier: tidied up there, and never a reason to refuse.
    const courier = truth.courierOf(order, f);
    if (!truth.halfBooked(courier)) return;
    truth.clearCourier(order, f);
    setImmediate(() => require('./shiprocketBooking').cancelShipment(courier.shippingOrderId).catch(() => {}));
  });

  money.settleCod(order);

  if (itemId && isPartial) {
    // One item off a standing order: the order is smaller, not cancelled.
    order.totalAmount = Math.max(0, Math.round((order.totalAmount - refundAmount) * 100) / 100);
  } else {
    order.cancelledBy = by;
    order.cancelledAt = new Date();
  }
  if (reason) order.cancellationReason = String(reason).slice(0, 500);

  // totalAmount is deliberately preserved: cancelled orders stay out of revenue
  // through paymentStatus, not by erasing their financial history.
  await (sent ? refunds.saveAfterRefund(order, sent) : order.save());

  // Paid in the seconds this took? Then it took units as well, and both go back.
  if (order.paymentMethod === 'razorpay' && order.paymentStatus === 'pending' && !isPartial && (await require('./orderClaim').paidMeanwhile(order, refundAmount))) {
    refundQueued = true;
    restock = true;
    setImmediate(() => require('./notify').notifyAdmins({ category: 'orders', title: `Paid while being cancelled · ${order.orderNumber} · ₹${refundAmount}`, body: `The order is cancelled and the refund is queued. ${require('./refundQueue').BY_ITSELF}`, url: `/admin/orders/${order._id}`, tag: `paid-dead-${order._id}` }).catch(() => {}));
  }

  /*
   * The shelf comes after the save. The refund has already gone out by now, so
   * a product that cannot be restocked (deleted, or a listing that no longer
   * passes its own rules) must not leave the order standing with the money
   * gone: pressing Cancel again would have asked for the refund twice.
   */
  if (restock) {
    for (const item of affected) {
      try {
        await inventory.applyInventoryChange({ productId: item.productId?._id || item.productId, quantity: item.quantity, type: 'return', orderId: order._id, performedBy: actorId });
      } catch (err) {
        console.error('cancel: stock not put back for', order.orderNumber, '-', err.message);
        setImmediate(() => require('./notify').notifyAdmins({ category: 'orders', title: `Stock not put back · ${order.orderNumber}`, body: `${item.name || 'An item'} × ${item.quantity} was cancelled but its stock could not be raised: ${err.message}. Set it by hand.`, url: `/admin/orders/${order._id}`, tag: `restock-failed-${order._id}-${item._id}` }).catch(() => {}));
      }
    }
  }

  // The rulebook's one charge: a seller cancelling an order they had accepted,
  // beyond the monthly allowance. Customer- and platform-caused cancellations
  // never reach it. After the save, so the count includes this one.
  if (by === 'seller' && sellerId) {
    const { chargeForSellerCancel } = require('./sellerCharges');
    const { charged } = await chargeForSellerCancel(order, sellerId, { by });
    if (charged) await order.save();
  }

  /*
   * Everyone who did NOT press the button hears about it (20 Sep 2026 - the
   * first live seller-cancel showed the dialog promising "the customer is
   * told why" while nothing told them). Amazon mails a cancellation from
   * whichever side it came; Flipkart tells the seller the customer cancelled.
   * Bell + mail through utils/notify, never in the way of the response.
   */
  setImmediate(() => tellEveryone(order, { by, sellerId, affected, refundAmount, refundQueued, reason }).catch((e) => console.error('cancel notifications failed:', e.message)));

  return {
    ok: true,
    refundQueued,
    refundAmount: order.paymentMethod === 'razorpay' && ['paid', 'refunded'].includes(order.paymentStatus) ? refundAmount : null,
    message: refundQueued
      ? `${itemId && isPartial ? 'Item' : 'Order'} cancelled. Your refund of ₹${refundAmount} is queued and goes out within two working days - we will mail you the moment it is raised.`
      : isPartial
        ? by === 'seller'
          ? 'Your items on this order have been cancelled and refunded'
          : itemId
          ? 'Item cancelled'
          : 'Everything that had not left the shop is cancelled. The rest is already on its way or delivered, so it can be returned instead.'
        : 'Order cancelled',
  };
};


/**
 * Whether a customer may still stop this order - the SAME question cancelOrderFor
 * answers, asked before the button is drawn.
 *
 * It exists because two screens were re-deriving it and getting it wrong. The
 * orders list offered "Cancel" on anything not yet delivered, including a
 * shipped parcel: the customer pressed it, the API refused with a 400, and all
 * they saw was a red error. A button that cannot work is worse than no button,
 * because it also tells them cancelling was possible and they missed it.
 *
 * One rule, read by the page and enforced by the endpoint, so the two can no
 * longer disagree.
 */
const canCancelOrder = (order) =>
  Boolean(order) &&
  CANCELLABLE.includes(order.status) &&
  !(order.paymentMethod === 'cod' && order.paymentStatus === 'paid') &&
  (!order.items || order.items.some((i) => i.status !== 'cancelled' && stillWithShop(order, i)));

/**
 * Give a coupon use back when the order it was spent on is called off.
 *
 * This is the half that makes counting a use early fair. A COD order spends the
 * use the moment it is placed, so that one customer cannot place five orders on
 * a one-per-person code - which is only reasonable if cancelling hands it back.
 *
 * Floored at zero: a count that goes negative would let a finished campaign
 * quietly reopen.
 */
const releaseCouponUse = async (order) => {
  if (!order?.couponCode) return;

  try {
    const Coupon = require('../models/Coupon');
    const code = String(order.couponCode).trim().toUpperCase();

    await Coupon.updateOne(
      { code, usedCount: { $gt: 0 } },
      { $inc: { usedCount: -1 } }
    );
    await Coupon.updateOne(
      { code, usedBy: { $elemMatch: { customerId: order.customerId, count: { $gt: 0 } } } },
      { $inc: { 'usedBy.$.count': -1 } }
    );
  } catch (err) {
    // Never fail a cancellation over this. The refund has already been raised;
    // a coupon count that is one too high is a far smaller problem than an
    // order stuck half-cancelled.
    console.error('Could not release coupon use for', order.orderNumber, '-', err.message);
  }
};


/**
 * Which lines the customer may still cancel one at a time.
 *
 * Same rule as the whole order - pending or processing, nothing shipped - and
 * a line already cancelled cannot be cancelled again. Sent with the order so
 * the page draws a Cancel on exactly the lines the endpoint will accept; the
 * page used to decide for itself and offered it on shipped parcels.
 *
 * @returns {string[]} item ids
 */
const cancellableItemIds = (order) =>
  CANCELLABLE.includes(order.status)
    ? (order.items || [])
        .filter((item) => item.status !== 'cancelled' && stillWithShop(order, item))
        .map((item) => String(item._id))
    : [];

module.exports = { stillWithShop, cancellableItemIds, cancelOrderFor, CANCELLABLE, canCancelOrder, releaseCouponUse };
