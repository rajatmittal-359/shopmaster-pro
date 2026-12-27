/**
 * What an order's lines are worth going BACK, and whether they ever took stock.
 *
 * WHY IT IS ONE FILE (27 Dec 2026)
 *   Five roads give money back - a whole cancel, a seller's part, one item, a
 *   return, a parcel that came back undelivered - and each did its own sum.
 *   Read side by side they disagreed: four forgot the coupon (a line sold for
 *   ₹400 gave back ₹500), the last part of a split order asked for the whole
 *   order again and was refused, and "Cancel this item" on a one-item order
 *   kept the delivery charge that "Cancel the order" gave back.
 *
 * THE RULE
 *   Each line gives back what was paid for it: price less its share of the
 *   discount. Delivery goes back with the LAST live line, because until then
 *   something is still being delivered. Added up over any order of cancelling,
 *   that is exactly what the customer paid, and never more.
 */
const round2 = (n) => Math.round(n * 100) / 100;

/** What the customer paid for this line. */
const linePaid = (item) =>
  Math.max(0, round2((Number(item.price) || 0) * (Number(item.quantity) || 1) - (Number(item.discountAmount) || 0)));

/** Its money is back, on its way, or on a list to be sent: never counted a second time. */
const isGiven = (item) => ['queued', 'processing', 'completed', 'owed'].includes(item.refundStatus);

/**
 * Whether these lines are the last of the order's money. Not the same question
 * as "is anything still standing": a returned line stands, and a line can be
 * refunded a moment before it is closed. Ask BEFORE marking them cancelled.
 */
const isLast = (order, lines) => {
  const giving = new Set(lines);
  const live = (order.items || []).filter((i) => i.status !== 'cancelled' && !isGiven(i));
  return live.length > 0 && live.every((i) => giving.has(i));
};

/**
 * What goes back for these lines. Ask BEFORE marking them cancelled.
 * @param {object} order
 * @param {object[]} lines members of order.items
 */
const refundFor = (order, lines) => {
  const live = (order.items || []).filter((i) => i.status !== 'cancelled' && !isGiven(i));
  const nothingLeft = isLast(order, lines);
  // Nothing was given back before and everything goes now: the figure the
  // customer was charged, to the paisa, not a sum that may round differently.
  if (nothingLeft && live.length === (order.items || []).length) return round2(Number(order.totalAmount) || 0);

  const goods = lines.filter((i) => !isGiven(i)).reduce((sum, i) => sum + linePaid(i), 0);
  return Math.min(round2(goods + (nothingLeft ? Number(order.shippingCharges) || 0 : 0)), round2(Number(order.totalAmount) || 0));
};

/**
 * Whether this order ever took units off the shelf.
 *
 * An online order only HOLDS units until it is paid for, so cancelling an
 * unpaid one must put nothing back. A paid order took them even when its hold
 * had lapsed before the money came (razorpayController.commitStockForOrder
 * then sells without a hold), which is why "consumed" alone is not the test.
 */
const tookStock = (order) =>
  order.paymentMethod === 'cod' || order.reservationStatus === 'consumed' || ['paid', 'refunded'].includes(order.paymentStatus);

/**
 * Write a raised or owed refund on the lines it is for. Added up they say
 * `amount`, the figure that was asked for: the delivery charge sits on the last
 * line, so nobody has to work it out again later and forget it.
 */
const stampRefund = (lines, { id = null, status, at = null }, amount) => {
  let left = amount;
  lines.forEach((item, n) => {
    const part = n === lines.length - 1 ? round2(left) : Math.min(linePaid(item), left);
    left = round2(left - part);
    Object.assign(item, { refundId: id, refundStatus: status, refundAmount: part, refundedAt: at });
  });
};

/**
 * Cash on delivery is "paid" once every part still standing has been handed
 * over. Asked wherever a parcel can become the last one: a delivery scan, but
 * also the other shop's part being cancelled or coming back - without that the
 * shop that did deliver was never paid.
 */
const settleCod = (order) => {
  if (order.paymentMethod !== 'cod' || order.paymentStatus !== 'pending') return false;
  const standing = (order.fulfilments || []).filter((f) => f.status !== 'cancelled');
  const done = standing.every((f) => ['delivered', 'returned'].includes(f.status));
  if (!done || !standing.some((f) => f.status === 'delivered')) return false;
  order.paymentStatus = 'paid';
  return true;
};

module.exports = { linePaid, isGiven, isLast, refundFor, tookStock, stampRefund, settleCod };
