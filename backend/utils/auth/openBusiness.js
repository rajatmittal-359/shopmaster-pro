/**
 * What has to finish before an account can be deleted (27 Dec 2026).
 *
 * WHY
 *   The account page promises "Open orders must finish first - if any are on
 *   the way, we will say so". Only sellers were ever checked, so a customer
 *   could delete the account with a parcel on the way and be left unable to
 *   track it, return it or answer a dispute. The sellers' check asked for "my
 *   id on some parcel, and an open state on some parcel": in a shared order
 *   another shop's parcel held them, while their own return, dispute or unpaid
 *   money did not.
 *
 * HOW
 *   Every question about one seller is a single $elemMatch on that seller's own
 *   parcel or line. "Unfinished" is what already holds a payout
 *   (utils/deliveryTruth.payoutBlockedReason): a return on its way back, a
 *   replacement owed, a dispute open.
 */
const Order = require('../../models/Order');
const Payout = require('../../models/Payout');
const Seller = require('../../models/Seller');

const MOVING = ['pending', 'processing', 'shipped'];
const UNFINISHED = [
  { returnStage: { $in: ['requested', 'picked'] } },
  { replacementStage: { $in: ['due', 'shipped'] } },
  { disputeStatus: 'open' },
];
// A checkout left at the payment page is stored as a pending order for ever.
// Nobody is waiting for it, so it holds nobody.
const REAL = { $or: [{ paymentMethod: 'cod' }, { paymentStatus: 'paid' }] };

const are = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/**
 * @param {ObjectId} userId
 * @param {{seller?: boolean}} [can]  whether the account sells (utils/capabilities)
 * @returns {Promise<string|null>} what to finish first, in words for the person; null = free to go
 */
const openBusinessOf = async (userId, { seller = false } = {}) => {
  const bought = await Order.countDocuments({
    customerId: userId,
    $and: [REAL, { $or: [{ status: { $in: MOVING } }, { fulfilments: { $elemMatch: { $or: UNFINISHED } } }] }],
  });
  if (bought) {
    return `You have ${are(bought, 'order', 'orders')} still open - on the way, or with a return or dispute in progress. Let it finish or cancel it from My orders, then delete the account.`;
  }
  if (!seller) return null;

  const parcels = await Order.countDocuments({
    ...REAL,
    fulfilments: { $elemMatch: { sellerId: userId, $or: [{ status: { $in: MOVING } }, ...UNFINISHED] } },
  });
  if (parcels) {
    return `Your shop has ${are(parcels, 'parcel', 'parcels')} still open - to deliver, coming back or in dispute. Finish or cancel first, then delete the account.`;
  }

  // The platform's own shop is never paid out (utils/payout), so waiting for a
  // payout there would be waiting for ever.
  const shop = await Seller.findOne({ userId }).select('isPlatformOwned').lean();
  if (shop?.isPlatformOwned) return null;

  // Owed = a payout raised and not yet paid, or a delivered, paid sale that no payout has taken.
  const [raised, unclaimed] = await Promise.all([
    Payout.countDocuments({ sellerId: userId, status: 'pending' }),
    Order.countDocuments({
      paymentStatus: 'paid',
      items: { $elemMatch: { sellerId: userId, payoutId: null, status: { $ne: 'cancelled' } } },
      fulfilments: { $elemMatch: { sellerId: userId, status: 'delivered', cashWithSeller: { $ne: true } } },
    }),
  ]);
  if (raised || unclaimed) {
    return 'We still owe your shop money. Check that your bank details are filled in and wait for the payout to be paid, then delete the account.';
  }
  return null;
};

module.exports = { openBusinessOf };
