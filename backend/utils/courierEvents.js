const notifier = require('./notify');

/**
 * What a courier fact means for the three people in an order (20 Sep 2026).
 *
 * WHY
 *   Reading Shiprocket's whole status list against ours showed four things
 *   the parcel record noted and nobody heard: a pickup that failed (the
 *   seller waits for a van that is not coming), a delivery attempt that
 *   failed (the customer does not know to keep the phone on), an RTO (a
 *   prepaid customer has paid for a parcel now travelling AWAY from them,
 *   and nothing refunded it - ever), a parcel the courier declared lost.
 *   Amazon mails "we attempted delivery" the same hour; Flipkart refunds an
 *   RTO when it reaches the seller. Ours now does the same, from the same
 *   events, whether the fact came by webhook or by the reconcile job.
 *
 * WHO PAYS FOR AN RTO
 *   The customer is refunded in full for that seller's lines - they never
 *   received anything and, unless they refused the parcel at the door, did
 *   nothing wrong. Whether the seller is charged the courier's RTO fee is the
 *   rulebook's business (utils/performance counts it; the admin sees the
 *   count); this file only makes sure the customer is whole and the stock is
 *   back on the shelf.
 */
const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const mine = (order, sellerId) => (order.items || []).filter((i) => String(i.sellerId) === String(sellerId) && i.status !== 'cancelled');
const orderMoney = require('./orderMoney');
const customerId = (order) => order.customerId?._id || order.customerId;
const prepaid = (order) => order.paymentMethod === 'razorpay' && ['paid', 'refunded'].includes(order.paymentStatus);

const tellCustomer = (order, note) => notifier.notify({ userId: customerId(order), role: 'customer', url: `/orders/${order._id}`, ...note }).catch(() => {});
const tellSeller = (sellerId, order, note) => notifier.notify({ userId: sellerId, role: 'seller', url: `/seller/orders/${order._id}`, ...note }).catch(() => {});
const tellAdmins = (order, note) => notifier.notifyAdmins({ url: `/admin/orders/${order._id}`, ...note }).catch(() => {});

/** The RTO parcel is back with the seller: stock returns, the customer's money returns. */
const settleRtoBack = async (order, fulfilment) => {
  const orderClaim = require('./orderClaim');
  let copy = order;
  // Held means another telling, or the other shop's parcel, is being settled
  // this second. Nobody presses a button here, so it is asked again.
  for (let go = 0; go < 4; go += 1) {
    if (go) {
      await new Promise((r) => { setTimeout(r, orderClaim.RETRY_MS * go); });
      copy = (await orderClaim.fresh(order)) || copy;
    }
    const done = await orderClaim.withClaim(copy, async () => {
      // As stored, not as carried here: this copy may be older than the refund.
      const now = await orderClaim.fresh(copy);
      const parcel = (now?.fulfilments || []).find((f) => String(f.sellerId) === String(fulfilment.sellerId));
      if (!parcel || !mine(now, parcel.sellerId).length) return { refunded: 0, queued: false, already: true };
      return settleHeldRto(now, parcel);
    });
    if (done.ok !== false) return done;
  }
  return { refunded: 0, queued: false, elsewhere: true };
};

const settleHeldRto = async (order, fulfilment) => {
  const lines = mine(order, fulfilment.sellerId);
  if (!lines.length) return { refunded: 0, queued: false };
  // Asked while the lines still read active (utils/orderMoney).
  const owing = lines.filter((i) => !orderMoney.isGiven(i));
  let amount = orderMoney.refundFor(order, owing);
  const last = orderMoney.isLast(order, owing);
  const inventory = require('../controllers/inventoryController');
  for (const item of lines) item.status = 'cancelled';
  let refunded = 0;
  let queued = false;
  let sent = null;
  const refunds = require('./refund');
  if (prepaid(order) && order.razorpayPaymentId && order.paymentStatus === 'paid' && amount >= refunds.MIN_REFUND) {
    const rq = require('./refundQueue');
    try {
      sent = await refunds.raise(order, owing, amount, { whole: last });
      amount = sent.amount;
      order.refundId = sent.id;
      order.refundStatus = sent.status;
      order.refundAmount = amount;
      order.refundedAt = new Date();
      if (last) order.paymentStatus = 'refunded';
      else orderMoney.stampRefund(owing, { id: sent.id, status: sent.status, at: order.refundedAt }, amount);
    } catch (err) {
      if (!last) rq.queueLines(order, owing, amount, err);
      else rq.queue(order, amount, err);
      queued = true;
    }
    refunded = amount;
  }
  orderMoney.settleCod(order);
  order.cancelledBy = order.cancelledBy || 'platform';
  order.cancellationReason = order.cancellationReason || 'Returned to origin by the courier (undelivered)';
  await (sent ? refunds.saveAfterRefund(order, sent) : order.save());
  // After the save, as in cancelOrder: told again after a failed save, the
  // courier's news would have put the units back a second time.
  for (const item of lines) {
    await inventory.applyInventoryChange({ productId: item.productId?._id || item.productId, quantity: item.quantity, type: 'return', orderId: order._id, performedBy: null }).catch((e) => console.error('rto stock restore failed:', e.message));
  }
  return { refunded, queued };
};

/**
 * @param {object} order
 * @param {object} fulfilment
 * @param {string[]} events  from applyCourierUpdate
 */
const notifyCourierEvents = async (order, fulfilment, events = []) => {
  const sellerId = fulfilment.sellerId;
  const ref = order.orderNumber || String(order._id).slice(-6);
  for (const ev of events) {
    try {
      if (ev === 'pickup_failed') {
        await tellSeller(sellerId, order, { category: 'orders', title: `Pickup did not happen · ${ref}`, body: `${fulfilment.pickupIssue || 'Pickup exception'}. The courier retries the next working day - keep the parcel packed and the phone on; if it says "error", press Retry in Shiprocket.`, tag: `pickup-failed-${order._id}-${sellerId}` });
      } else if (ev === 'courier_cancelled') {
        await tellSeller(sellerId, order, { category: 'orders', title: `The courier cancelled the booking · ${ref}`, body: 'Nobody is coming for this parcel now. The order still stands - open it and book the courier again.', tag: `courier-cancelled-${order._id}-${sellerId}` });
        await tellAdmins(order, { category: 'orders', title: `Courier booking cancelled · ${ref}`, body: `Shiprocket says the shipment is cancelled. The parcel is back with the shop to be booked again${fulfilment.replacementStage === 'shipped' ? '. It was an exchange parcel, so please settle it by hand' : ''}.`, tag: `courier-cancelled-admin-${order._id}-${sellerId}` });
      } else if (ev === 'ndr') {
        await tellCustomer(order, { category: 'orders', title: `The courier tried to deliver · ${ref}`, body: `${fulfilment.ndrReason || 'Could not deliver'}. They will try again - please keep your phone reachable.`, tag: `ndr-${order._id}` });
        await tellSeller(sellerId, order, { category: 'orders', title: `Delivery attempt failed · ${ref}`, body: `${fulfilment.ndrReason || 'Undelivered'}. The courier retries; nothing to do unless it repeats.`, tag: `ndr-seller-${order._id}-${sellerId}` });
      } else if (ev === 'rto_started') {
        await tellCustomer(order, { category: 'orders', title: `Your parcel is coming back to the seller · ${ref}`, body: prepaid(order) ? 'The courier could not deliver it after their attempts and is returning it. Your refund is raised the day it reaches the seller.' : 'The courier could not deliver it after their attempts and is returning it. Nothing was charged.', tag: `rto-${order._id}` });
        await tellSeller(sellerId, order, { category: 'orders', title: `RTO started · ${ref}`, body: `${fulfilment.rtoReason || 'Return to origin'}. It comes back to your pickup address; the customer is refunded when it arrives.`, tag: `rto-seller-${order._id}-${sellerId}` });
        await tellAdmins(order, { category: 'orders', title: `RTO · ${ref}`, body: `${fulfilment.rtoReason || 'Return to origin'} - refund goes out automatically when it reaches the seller.`, tag: `rto-admin-${order._id}` });
      } else if (ev === 'rto_back') {
        const { refunded, queued, elsewhere, already } = await settleRtoBack(order, fulfilment);
        // Settled and told by whoever came first.
        if (already) continue;
        if (elsewhere) {
          await tellAdmins(order, { category: 'orders', title: `Check this undelivered parcel · ${ref}`, body: 'It is back with the seller, but the order was being changed at that moment. If it still shows as not refunded, settle it by hand.', tag: `rto-check-${order._id}-${sellerId}` });
          continue;
        }
        await tellCustomer(order, { category: 'orders', title: refunded ? `Refund of ${money(refunded)} raised · ${ref}` : `Order closed · ${ref}`, body: refunded ? (queued ? 'The undelivered parcel is back with the seller. Your refund is queued and goes out within two working days.' : 'The undelivered parcel is back with the seller. Your refund reaches the way you paid in 5-7 working days.') : 'The undelivered parcel is back with the seller. Nothing was charged.', tag: `rto-back-${order._id}` });
        await tellSeller(sellerId, order, { category: 'orders', title: `RTO parcel is back · ${ref}`, body: `Stock is counted back in. Check the parcel; ${refunded ? 'the customer has been refunded' : 'nothing had been charged'}.`, tag: `rto-back-seller-${order._id}-${sellerId}` });
      } else if (ev === 'lost') {
        await tellAdmins(order, { category: 'orders', title: `Courier reports the parcel LOST/DAMAGED · ${ref}`, body: `${fulfilment.lostReason || 'Lost'}. Raise the claim in Shiprocket (Orders → the shipment → Raise claim; insured up to ₹5,000) and settle the customer from the order page.`, tag: `lost-${order._id}` });
        await tellCustomer(order, { category: 'orders', title: `A problem with your parcel · ${ref}`, body: 'The courier reports it lost or damaged in transit. We are settling this - you will hear from us within two working days with a refund or a replacement.', tag: `lost-customer-${order._id}` });
        await tellSeller(sellerId, order, { category: 'orders', title: `Parcel lost in transit · ${ref}`, body: `${fulfilment.lostReason || 'Lost'}. The platform is raising the courier claim; nothing to do yet.`, tag: `lost-seller-${order._id}-${sellerId}` });
      }
    } catch (err) {
      console.error(`courier event ${ev} for ${ref} failed:`, err.message);
    }
  }
};

/**
 * Undelivered parcels that came back and were never settled (27 Dec 2026).
 *
 * "It is back" is said once. If the server stopped between writing that down
 * and settling it, or the settling could not be saved, nobody was told again:
 * the parcel read 'returned', and the customer who had paid was owed the money
 * with nothing in any queue. Two weeks back is far enough for a missed one and
 * near enough to leave old, hand-settled orders alone.
 */
const settleMissedReturns = async ({ now = new Date() } = {}) => {
  const Order = require('../models/Order');
  const ago = (ms) => new Date(now.getTime() - ms);
  const between = { $lt: ago(15 * 60 * 1000), $gt: ago(14 * 86400000) };
  const orders = await Order.find({ paymentMethod: 'razorpay', paymentStatus: 'paid', fulfilments: { $elemMatch: { status: 'returned', returnStage: null, returnedAt: between } } }).limit(50);
  let settled = 0;
  for (const order of orders) {
    for (const f of order.fulfilments) {
      if (f.status !== 'returned' || f.returnStage || !mine(order, f.sellerId).length) continue;
      await notifyCourierEvents(order, f, ['rto_back']);
      settled += 1;
    }
  }
  return { settled };
};

module.exports = { notifyCourierEvents, settleRtoBack, settleMissedReturns };
