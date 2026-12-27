const mongoose = require('mongoose');
const Order = require('../models/Order');
const Seller = require('../models/Seller');
const User = require('../models/User');
const Address = require('../models/Address');
const truth = require('./deliveryTruth');
const shipment = require('./shipmentBooking');
const { classifyBookingFailure } = require('./bookingFailure');
const { shippingNotificationEmail } = require('./emailTemplates');
const { WAITING } = require('./lateDispatch');

/**
 * Booking the courier for one seller's parcel (moved out of sellerController,
 * 27 Dec 2026).
 *
 * WHY IT IS SHARED
 *   The seller presses it from their panel. When a shop has packed the parcel
 *   but cannot get into its panel, the admin has to be able to press it for
 *   them - from the admin's own login, never by borrowing the shop's, so the
 *   order says who really did it. Two copies of these checks would drift.
 *
 * ONE PARCEL, ONE COURIER
 *   shipmentBooking refuses an order that is already booked, but it looks at a
 *   copy read before the courier was called, and that call takes seconds. Two
 *   people pressing together both saw "not booked" and both paid for a rider.
 *   So the parcel is claimed in the database first (bookingStartedAt) and only
 *   the one whose write landed goes on. The claim lapses after five minutes, in
 *   case the server stops halfway.
 *
 * Answers { status, body } for the controller to send. Throws only on faults
 * nobody planned for.
 */
const CLAIM_MS = 5 * 60 * 1000;

const no = (status, message, extra = {}) => ({ status, body: { success: false, message, ...extra } });

/** The two pickup problems, for the admin: the seller's wording tells the reader to fix their own shop. */
const ADMIN_SAYS = {
  address: 'This shop has not saved a pickup address, so a courier would not know where to collect. Add it under Sellers, then Edit shop.',
  nickname: 'The pickup address of this shop is not registered with Shiprocket yet. Add it there, then put its nickname under Sellers, then Edit shop.',
};

/**
 * Where the rider goes for this shop, or why no courier can be sent.
 *
 * A third-party seller ships from THEIR verified Shiprocket pickup address,
 * named by its nickname; the platform shop from the env default. An exchange
 * parcel asks here too: it named no address, so its rider went to the house shop.
 */
const pickupFor = (sellerProfile, { byAdmin = false, sameDay = false } = {}) => {
  const pickup = truth.pickupAddressFor(sellerProfile);
  if (!pickup.ok) return { ok: false, message: byAdmin && sellerProfile ? ADMIN_SAYS.address : pickup.reason };
  if (sellerProfile.isPlatformOwned) return { ok: true };

  const pickupLocation = sellerProfile.pickupAddress?.shiprocketNickname;
  if (!pickupLocation && !sameDay) {
    if (byAdmin) return { ok: false, message: ADMIN_SAYS.nickname };
    setImmediate(() => require('./notify').notifyAdmins({ category: 'account', title: `Pickup address not registered in Shiprocket · ${sellerProfile.businessName || 'a shop'}`, body: 'Shiprocket → Settings → Company Setup → Pick Up Address → Add (their address + phone; they answer the OTP call) → then Admin → Sellers → this shop → Shiprocket pickup nickname.', url: `/admin/sellers/${sellerProfile._id}`, tag: `pickup-nick-${sellerProfile._id}` }).catch(() => {}));
    return { ok: false, message: 'Your pickup address is not registered with the courier yet. The admin has been told and will finish it - usually the same day.' };
  }
  return { ok: true, pickupLocation, pickupPincode: sellerProfile.pickupAddress?.pincode };
};

/** Take the parcel for booking. True only for the one whose write landed (ONE PARCEL, ONE COURIER above). */
const claimParcel = async (orderId, sellerId, where) => {
  const now = new Date();
  const claim = await Order.updateOne(
    {
      _id: orderId,
      // Nor while it is being cancelled or refunded: the rider would be for nothing.
      ...require('./orderClaim').free(now.getTime()),
      fulfilments: {
        $elemMatch: {
          sellerId,
          ...where,
          $or: [{ bookingStartedAt: null }, { bookingStartedAt: { $lt: new Date(now.getTime() - CLAIM_MS) } }],
        },
      },
    },
    { $set: { 'fulfilments.$[mine].bookingStartedAt': now } },
    { arrayFilters: [{ 'mine.sellerId': sellerId }] }
  );
  return Boolean(claim.matchedCount);
};
const releaseParcel = (orderId, sellerId) =>
  Order.updateOne({ _id: orderId }, { $set: { 'fulfilments.$[mine].bookingStartedAt': null } }, { arrayFilters: [{ 'mine.sellerId': sellerId }] });

const bookParcel = async ({ orderId, sellerId: shopId, by, actorId, reason = null }) => {
  if (!mongoose.isValidObjectId(orderId)) return no(400, 'Invalid order id');
  // The admin's request carries the id as text. An array filter that compared
  // text with an ObjectId would match no parcel: a courier booked, nothing recorded.
  const sellerId = new mongoose.Types.ObjectId(String(shopId));
  const byAdmin = by === 'admin';

  // Scoped to this seller's own lines, so one seller cannot ship another's order.
  const order = await Order.findOne({ _id: orderId, 'items.sellerId': sellerId })
    .populate('items.productId', 'weight sku')
    // The courier needs a PERSON to hand the parcel to, and an address to
    // reach them on. Without this the booking fell back to the address
    // nickname ("Home", "Relative (test delivery)") and to the shop's own
    // no-reply email.
    .populate('customerId', 'name email');

  if (!order) return no(404, 'Order not found');

  // A prepaid order that has not been paid for must not be shipped.
  if (order.paymentMethod !== 'cod' && order.paymentStatus !== 'paid') {
    return no(400, 'This order has not been paid for yet');
  }

  const address = await Address.findById(order.shippingAddressId);
  if (!address) return no(400, 'Delivery address is missing');

  /*
   * Do we know where to COLLECT from?
   *
   * Booking reads the pickup address out of the environment, which is the
   * platform shop's. For any other seller that would send a courier to the
   * wrong door for a parcel sitting in their shop - the fee is charged, the
   * rider finds nothing, and nothing errors because the booking itself
   * succeeded. Refusing costs a message to somebody who can fix it in a
   * minute; guessing costs a wasted pickup and a waiting customer.
   */
  const sellerProfile = await Seller.findOne({ userId: sellerId });
  const from = pickupFor(sellerProfile, { byAdmin, sameDay: order.deliveryOption === 'same_day' });
  if (!from.ok) return no(400, from.message);

  // The goods of an exchange are sent from their own button, prepaid: booked
  // here, a cash order's rider would ask the customer to pay a second time.
  if ((order.fulfilments || []).find((f) => String(f.sellerId) === String(sellerId))?.replacementStage === 'due') {
    return no(400, 'This is an exchange. Open the order and press "Send the replacement".');
  }

  /*
   * The courier's ids go on the PARCEL. The order keeps a copy only when there
   * is one parcel: with two it was the second shop's word over the first's.
   */
  const onlyParcel = (order.fulfilments || []).length <= 1;
  const idsOf = (u) => ({
    ...(onlyParcel ? u : {}),
    'fulfilments.$[mine].shippingOrderId': u.shippingOrderId || null,
    'fulfilments.$[mine].shipmentId': u.shippingShipmentId || null,
  });

  const mine = { arrayFilters: [{ 'mine.sellerId': sellerId }] };
  if (!(await claimParcel(order._id, sellerId, { status: { $in: WAITING } }))) {
    return no(409, 'This parcel is being booked right now, or has already been sent or cancelled. Reload the page to see where it stands.');
  }
  // Asked once the parcel is ours: from here on a cancel waits for us.
  const refunds = require('./refund');
  if (await refunds.unsettled(order._id, order.items, sellerId).catch(async (err) => { await releaseParcel(order._id, sellerId); throw err; })) {
    await releaseParcel(order._id, sellerId);
    return no(409, refunds.UNSETTLED);
  }

  let result;
  try {
    // Same-day does not use Shiprocket's saved nickname - Borzo is told the
    // address itself, so it needs this seller's own (2.84). Built by the one
    // helper the checkout quote also used, so the rider is sent where the
    // customer was quoted from.
    result = await shipment.bookForOrder(shipment.parcelOrder(order, sellerId), address, {
      pickupLocation: from.pickupLocation,
      pickupPincode: from.pickupPincode,
      pickup: require('./borzo').sameDayPickupFor(sellerProfile),
    });
  } catch (err) {
    await releaseParcel(order._id, sellerId);
    throw err;
  }

  if (!result.ok) {
    /*
     * Write the failure down.
     *
     * It used to live only in the red toast in front of whoever pressed the
     * button. Nothing was recorded, so nothing could chase it: the order sat
     * in 'processing' looking exactly like one nobody had got round to yet,
     * the customer's page went on saying "being prepared", and the one person
     * who knew had closed the tab. A flat Shiprocket wallet is invisible in
     * exactly that way - bookings stop dead and no screen says so.
     */
    // Which wallet to top up depends on which courier refused: same-day is
    // Borzo, everything else Shiprocket, and they are separate accounts on
    // separate dashboards. `shipmentBooking` picks the same way.
    const courier = order.deliveryOption === 'same_day' ? 'borzo' : 'shiprocket';
    const { kind, advice } = classifyBookingFailure(result.reason, courier);

    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          // Ids a half-finished booking left behind, so a shipment that
          // exists at the courier is never invisible here.
          ...(result.update ? idsOf(result.update) : {}),
          'fulfilments.$[mine].bookingFailedReason': result.reason,
          'fulfilments.$[mine].bookingFailedKind': kind,
          'fulfilments.$[mine].bookingFailedAt': new Date(),
          'fulfilments.$[mine].bookingStartedAt': null,
        },
        $inc: { 'fulfilments.$[mine].bookingAttempts': 1 },
      },
      mine
    );

    // `advice`: what to do about it, which the courier's own wording rarely
    // says - "recharge your Shiprocket wallet" is addressed to the account
    // holder, who on a marketplace is usually not this seller.
    return no(409, result.reason, { advice, kind });
  }

  /*
   * Move THIS SELLER'S parcel to shipped, not just the order.
   *
   * The order's status is DERIVED from its fulfilments (see deriveStatus in
   * models/Order.js). Writing status:'shipped' straight onto the order while
   * the seller's fulfilment still said 'pending' left the two disagreeing -
   * and the next time the document was saved through Mongoose the hook would
   * recompute status from the fulfilments and quietly put it back to pending,
   * on an order whose parcel was already with a courier.
   *
   * In a split order it matters more: only the seller who booked has shipped,
   * and the order as a whole is only as far along as its least advanced part.
   */
  const { shippingCourierName: courierName, shippingAwb: awb, shippingTrackingUrl: trackingUrl } = result.update;
  // updateOne skips the hook that derives the order's status, so it is asked for
  // here - with this parcel gone and every other one where it stands.
  const status = Order.deriveStatus(
    (order.fulfilments || []).map((f) => ({ status: String(f.sellerId) === String(sellerId) ? 'shipped' : f.status }))
  );
  await Order.updateOne(
    { _id: order._id },
    {
      $set: {
        ...idsOf(result.update),
        status,
        'fulfilments.$[mine].status': 'shipped',
        'fulfilments.$[mine].shippedAt': new Date(),
        'fulfilments.$[mine].courierName': courierName,
        'fulfilments.$[mine].awb': awb,
        'fulfilments.$[mine].shippingProvider': result.update.shippingProvider,
        'fulfilments.$[mine].trackingUrl': trackingUrl || null,
        'fulfilments.$[mine].bookedBy': by,
        'fulfilments.$[mine].bookedById': actorId,
        'fulfilments.$[mine].bookedReason': reason,
        'fulfilments.$[mine].bookingStartedAt': null,
        // The parcel is booked, so the old failure is history, not news.
        'fulfilments.$[mine].bookingFailedReason': null,
        'fulfilments.$[mine].bookingFailedKind': null,
        'fulfilments.$[mine].bookingFailedAt': null,
      },
    },
    mine
  );

  /*
   * Tell the customer their parcel is moving.
   *
   * This path sent NOTHING. The shipping email existed, but only the manual
   * "save tracking" form ever sent it - so a seller who used the actual
   * button, the one that books the courier, left the customer with no word
   * from the shop at all. They would learn about it from the courier's own
   * SMS, which is how a shop teaches people that it is not the place to look.
   *
   * Non-blocking on purpose: a booking that succeeded must not be reported
   * as failed because an email did not go out.
   */
  setImmediate(async () => {
    try {
      const customer = await User.findById(order.customerId).select('name email');
      if (!customer) return;

      const { subject, html, text } = shippingNotificationEmail(
        { ...order.toObject(), _id: order._id, orderNumber: order.orderNumber },
        customer,
        { courierName, trackingNumber: awb, shippedDate: new Date() }
      );
      await require('./notifyCustomer').shipped(order, { courierName, trackingNumber: awb }, { subject, html, text });
    } catch (err) {
      console.error('Shipping email failed for', order.orderNumber, '-', err.message);
    }
  });

  // A rider is on the way to the shop's door: the shop must hear it from us.
  if (byAdmin) setImmediate(() => require('./notifySeller').courierBookedByAdmin(order._id, sellerId, { reason, courierName, awb }));

  return {
    status: 200,
    body: {
      success: true,
      message: result.pickupScheduled
        ? 'Courier booked and pickup requested'
        : 'Courier booked. Pickup could not be scheduled - request it from the courier dashboard.',
      tracking: { courierName, trackingNumber: awb, trackingUrl },
    },
  };
};

module.exports = { bookParcel, pickupFor, claimParcel, releaseParcel };
