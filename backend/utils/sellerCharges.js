const Order = require('../models/Order');
const SellerCharge = require('../models/SellerCharge');
const rules = require('../config/sellerRules');

const DAY = 24 * 60 * 60 * 1000;
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * The one rule with money attached: a seller who cancels an order they had
 * accepted pays for it - after a monthly allowance, and never when the
 * customer or the platform asked for the cancellation.
 *
 * Called from cancelOrderFor after the order is saved. Counts this seller's
 * seller-caused cancellations in the last 30 days (this one included); the
 * first `cancelFreePer30Days` cost nothing, every one after costs
 * `cancelPenalty`, written to the SellerCharge ledger with `payoutId: null`
 * so the next payout can claim it exactly once. The amount is also stamped on
 * the parcel so the seller sees it on the order card, next to the reason.
 *
 * @returns {{ charged: number, countThisMonth: number }}
 */
const chargeForSellerCancel = async (order, sellerId, { by }) => {
  if (by !== 'seller') return { charged: 0, countThisMonth: 0 };

  const since = new Date(Date.now() - 30 * DAY);
  const countThisMonth = await Order.countDocuments({
    'items.sellerId': sellerId,
    cancelledBy: 'seller',
    cancelledAt: { $gte: since },
  });

  if (countThisMonth <= rules.cancelFreePer30Days) return { charged: 0, countThisMonth };

  const amount = rules.cancelPenalty;
  await SellerCharge.create({
    sellerId,
    orderId: order._id,
    orderNumber: order.orderNumber || null,
    kind: 'seller_cancel',
    amount,
    note: `Cancellation ${countThisMonth} in 30 days; ${rules.cancelFreePer30Days} are free`,
    payoutId: null,
  });

  const parcel = (order.fulfilments || []).find((f) => String(f.sellerId) === String(sellerId));
  if (parcel) parcel.cancelPenalty = amount;

  return { charged: amount, countThisMonth };
};

/**
 * Nets this seller's unclaimed charges off a payout that has just been
 * totalled, and claims them so no later payout can take them again.
 *
 * A payout never goes below zero: at INR 50 a charge, a remainder larger
 * than a whole payout means a shop that sells almost nothing and cancels a
 * lot - a conversation for the admin, not a debt to chase. The written-off
 * part is visible in `deductions` versus the charges' own amounts.
 */
const applyChargesToPayout = async (payout, deps = {}) => {
  const findUnclaimed =
    deps.findUnclaimed ||
    (async () => SellerCharge.find({ sellerId: payout.sellerId, payoutId: null, $or: [{ dueAt: null }, { dueAt: { $lte: new Date() } }] }).lean());
  const claim =
    deps.claim ||
    (async (ids, payoutId) =>
      SellerCharge.updateMany({ _id: { $in: ids } }, { $set: { payoutId, claimedAt: new Date() } }));

  /*
   * Commission first, and only what fits: it is our share of money the shop
   * already holds, not a penalty, so what does not fit waits for a later
   * payout instead of being written off.
   */
  const all = await findUnclaimed();
  let room = payout.netPayable;
  const charges = all.filter((c) => {
    if (c.kind !== 'cod_commission') return true;
    if (c.amount > room) return false;
    room = round2(room - c.amount);
    return true;
  });
  if (!charges.length) return payout;

  const owed = round2(charges.reduce((sum, c) => sum + (c.amount || 0), 0));
  const taken = Math.min(owed, payout.netPayable);
  payout.deductions = round2(taken);
  payout.netPayable = round2(payout.netPayable - taken);
  await claim(charges.map((c) => c._id), payout._id);
  return payout;
};

/**
 * The shop delivered a cash-on-delivery parcel by hand and kept the cash.
 *
 * It was then paid the same sale again by the next payout (27 Dec 2026). Now
 * the sale never enters a payout; what we are owed is the cash less what the
 * shop earns, taken from a later payout once the return window has closed. The
 * delivery charge stays with whoever did the delivering. Where a coupon WE paid
 * for makes it come out the other way, the admin is told to send the
 * difference - rare enough not to need a second ledger.
 */
const chargeForHandCod = async (order, sellerId) => {
  const { linePaid } = require('./orderMoney');
  const lines = (order.items || []).filter((i) => String(i.sellerId) === String(sellerId) && i.status !== 'cancelled');
  const owed = round2(lines.reduce((n, i) => n + linePaid(i) - (Number(i.sellerEarning) || 0), 0));
  if (owed > 0) {
    await SellerCharge.create({
      sellerId,
      orderId: order._id,
      orderNumber: order.orderNumber || null,
      kind: 'cod_commission',
      amount: owed,
      note: 'Commission on a cash-on-delivery order you delivered yourself; you kept the cash',
      dueAt: new Date(Date.now() + require('./payout').RETURN_WINDOW_DAYS * DAY),
      payoutId: null,
    });
  } else if (owed < 0) {
    await require('./notify').notifyAdmins({ category: 'orders', title: `Send the shop ₹${-owed} by hand · ${order.orderNumber}`, body: 'The shop took the cash itself, and a coupon paid for by the platform made that less than the shop earns.', url: `/admin/orders/${order._id}`, tag: `cod-short-${order._id}-${sellerId}` });
  }
  return owed;
};

/** The sale came back: no commission on it. One already taken is left; the note on the order says so. */
const dropHandCodCharge = (order, sellerId) => SellerCharge.deleteMany({ orderId: order._id, sellerId, kind: 'cod_commission', payoutId: null });

module.exports = { chargeForHandCod, dropHandCodCharge, chargeForSellerCancel, applyChargesToPayout };
