/**
 * Who is allowed to say a parcel arrived, and whose money that moves.
 *
 * THE PROBLEM
 *   Every party in an order has a reason to lie about delivery. A seller is
 *   paid once a parcel is delivered and the return window shuts, so "delivered"
 *   is worth money to them. A customer who says a parcel never came keeps the
 *   goods and gets a refund. Both claims were accepted at face value:
 *
 *     - a seller pressed "Mark as delivered" and that set deliveredAt, which
 *       started the return window, which released their own payout. They were
 *       marking their own homework.
 *     - on COD the same button flipped paymentStatus to 'paid' - the seller
 *       declaring that money they collect had been collected.
 *     - a customer pressed Return and was refunded instantly, before anything
 *       was picked up, and the stock was counted back in as sellable.
 *     - the courier webhook refuses to move a parcel backwards, so a seller who
 *       declared delivery early made a claim the real courier could no longer
 *       correct. The lie became permanent.
 *
 * THE RULE
 *   The party with money at stake does not record the fact. It comes from
 *   whoever has no stake in the answer - which for a delivery is the courier.
 *   This is what Amazon and Flipkart do: an Amazon self-ship seller confirms a
 *   SHIPMENT (carrier and tracking number) and never a delivery, and Flipkart
 *   refunds "once the returned product has been received by the seller", not
 *   when it is asked for.
 *
 *   Where there is genuinely no third party - a parcel handed over by hand in
 *   the same city - the seller's word is accepted but recorded AS the seller's
 *   word, and the customer is asked. Silence confirms it after
 *   SELF_DELIVERY_CONFIRM_DAYS, because otherwise nothing ever completes.
 */

/** Days a customer has to object to a delivery only the seller has claimed. */
const SELF_DELIVERY_CONFIRM_DAYS = 3;

/**
 * The courier of ONE parcel (27 Dec 2026).
 *
 * The ids used to be read off the order. In a basket from two shops that made
 * the first shop's courier the second shop's too: it could not book, could not
 * cancel, and could not say it had delivered by hand. They belong to the
 * parcel. The order's own copy is the answer only where there is one parcel, or
 * where it names the same AWB (orders booked before the parcel kept them all).
 */
const courierOf = (order, fulfilment) => {
  const f = fulfilment || {};
  const mine = {
    shippingProvider: f.shippingProvider && f.shippingProvider !== 'none' ? f.shippingProvider : null,
    shippingAwb: f.awb || null,
    shippingOrderId: f.shippingOrderId || null,
    shippingShipmentId: f.shipmentId || null,
  };
  const onlyParcel = (order?.fulfilments || []).length <= 1;
  const same = mine.shippingAwb ? mine.shippingAwb === order?.shippingAwb : onlyParcel;
  if (!same) return mine;
  for (const key of Object.keys(mine)) mine[key] = mine[key] || order?.[key] || null;
  return mine;
};

/**
 * A booking that stopped halfway: Shiprocket made the shipment and then no
 * courier took it (an empty wallet, most often). There is no AWB, so nobody is
 * coming. It read as "booked", and the parcel could then neither be booked
 * again nor cancelled.
 */
const halfBooked = (courier) => Boolean(courier.shippingShipmentId && !courier.shippingAwb);

/** A courier is carrying this parcel, so the courier is the one who knows. */
const hasCourier = (order, fulfilment) => {
  const courier = courierOf(order, fulfilment);
  return Boolean(courier.shippingAwb || courier.shippingOrderId) && !halfBooked(courier);
};

/** The booking is over: nothing of it may stay on the parcel, or on the order if it was this one's. */
const clearCourier = (order, fulfilment) => {
  const was = courierOf(order, fulfilment);
  Object.assign(fulfilment, {
    shippedAt: null, awb: null, courierName: null, shippingProvider: 'none',
    shipmentId: null, shippingOrderId: null, trackingUrl: null,
    // Scans and an ETD belong to the booking that has just ended.
    courierStatus: null, courierStatusAt: null, expectedDeliveryAt: null, scans: [],
  });
  const orders = (order.fulfilments || []).length <= 1 || (was.shippingAwb && was.shippingAwb === order.shippingAwb);
  if (orders) {
    Object.assign(order, {
      shippingAwb: null, shippingOrderId: null, shippingShipmentId: null, shippingTrackingUrl: null,
      trackingInfo: { courierName: null, trackingNumber: null, shippedDate: null },
    });
  }
};

/**
 * May this seller declare their own parcel delivered?
 *
 * Only when nobody better can answer. With a courier booked the tracking feed
 * is the answer and the seller pressing a button ahead of it is either a
 * mistake or a lie - and because the webhook will not walk a parcel backwards,
 * it is one nothing can undo.
 *
 * @returns {{allowed: boolean, reason?: string}}
 */
const sellerMayDeclareDelivered = (order, fulfilment) => {
  if (hasCourier(order, fulfilment)) {
    return {
      allowed: false,
      reason:
        'A courier is carrying this parcel, so the delivery is confirmed by their tracking, not here. It updates on its own.',
    };
  }
  return { allowed: true };
};

/**
 * Is a delivery only the seller has claimed still waiting on the customer?
 *
 * True while the customer could still object. The parcel counts as delivered
 * for everything the customer sees - it is their goods - but the seller's money
 * stays put until this is over.
 */
const awaitingCustomerConfirmation = (fulfilment, now = new Date()) => {
  if (!fulfilment || fulfilment.status !== 'delivered') return false;
  if (fulfilment.deliveryConfirmedBy !== 'seller') return false;
  if (!fulfilment.deliveredAt) return false;

  const closesAt = new Date(
    new Date(fulfilment.deliveredAt).getTime() +
      SELF_DELIVERY_CONFIRM_DAYS * 24 * 60 * 60 * 1000
  );
  return now < closesAt;
};

/**
 * Whether COD money may be treated as collected.
 *
 * Only the party who took the cash can say it was taken. With a courier that is
 * the courier's delivery scan; by hand it is the seller, who did take it.
 * A seller marking a courier parcel "delivered" was declaring cash collected
 * for money that had not reached them either.
 */
const codMayBeMarkedPaid = (order, fulfilment, confirmedBy) =>
  order?.paymentMethod === 'cod' &&
  (confirmedBy === 'courier' ||
    (confirmedBy === 'seller' && !hasCourier(order, fulfilment)));

/**
 * Why this seller's money is not moving yet, if it is not.
 *
 * Payouts are irreversible in practice - once a seller has been paid, getting
 * it back means taking it off a future payout they may never earn. So anything
 * unresolved holds the money rather than chasing it afterwards.
 *
 * @returns {string|null} a reason, or null when nothing is blocking
 */
const payoutBlockedReason = (fulfilment, now = new Date()) => {
  if (!fulfilment) return null;

  if (fulfilment.disputeStatus === 'open') {
    return 'A dispute on this order is open.';
  }
  // A return in flight, or waiting to be looked at. 'rejected' is settled, and
  // 'received' has already been refunded, so neither holds anything.
  if (['requested', 'picked'].includes(fulfilment.returnStage)) {
    return 'The customer has started a return.';
  }
  /*
   * An exchange owed, or on its way.
   *
   * returnStage reads 'received' by this point - the faulty item IS back - so
   * the check above has already let go. But an exchange is only half finished
   * there: no money was refunded and the customer is holding nothing. Paying
   * the seller now would pay them for a sale whose goods are on a shelf in
   * their own shop.
   *
   * It clears when the courier scans the replacement as delivered, and the
   * customer's return window then runs from THAT delivery.
   */
  if (['due', 'shipped'].includes(fulfilment.replacementStage)) {
    return fulfilment.replacementStage === 'due'
      ? 'A replacement for this order has not been sent yet.'
      : 'A replacement for this order is still on its way.';
  }
  if (awaitingCustomerConfirmation(fulfilment, now)) {
    return 'Waiting for the customer to confirm they received it.';
  }
  return null;
};


/**
 * Whether we know where to collect this seller's parcel from.
 *
 * WHY IT REFUSES RATHER THAN FALLING BACK
 *   Shipping used to read one pickup address out of the environment and use it
 *   for every seller. With one shop that is correct by accident. With a second
 *   seller it silently sends a courier to the PLATFORM's door for a parcel
 *   sitting in somebody else's shop - the fee is spent, the rider finds
 *   nothing, and no error is raised anywhere because the booking succeeded.
 *
 *   A fallback is exactly the wrong instinct here: the cost of guessing is a
 *   wasted pickup and a customer waiting on a parcel that was never collected,
 *   while the cost of refusing is a clear message to somebody who can fix it in
 *   a minute.
 *
 * The platform's own shop is exempt because SHIPROCKET_PICKUP_LOCATION IS its
 * address - that is whose account the shipments are booked on.
 *
 * @param {object} seller  the Seller profile, or null
 * @returns {{ok: boolean, reason?: string}}
 */
const pickupAddressFor = (seller) => {
  if (!seller) {
    return { ok: false, reason: 'No seller profile was found for this order' };
  }
  if (seller.isPlatformOwned) return { ok: true };

  const p = seller.pickupAddress || {};
  if (!p.address1 || !p.pincode || !p.phone) {
    return {
      ok: false,
      reason:
        'Add your pickup address before shipping. Without it a courier would be sent to the wrong place, and the pickup is charged either way.',
    };
  }
  return { ok: true, address: p };
};


/**
 * Whether the customer may open a dispute on this order right now.
 *
 * Amazon's A-to-z has the same two gates: something must have been sent (a
 * parcel that never moved is a cancellation, not an argument), and one
 * argument at a time. Decided here so the order page and `raiseDispute` give
 * one answer - the page draws "Something's wrong" only where the endpoint
 * would accept it.
 *
 * @returns {{allowed: boolean, reason: 'not_sent'|'already_open'|null}}
 */
const customerMayDispute = (order) => {
  const arguable = (order.fulfilments || []).filter((f) =>
    ['shipped', 'delivered'].includes(f.status)
  );
  if (!arguable.length) return { allowed: false, reason: 'not_sent' };
  if (arguable.some((f) => f.disputeStatus === 'open')) {
    return { allowed: false, reason: 'already_open' };
  }
  return { allowed: true, reason: null };
};

module.exports = {
  courierOf,
  halfBooked,
  clearCourier,
  customerMayDispute,
  SELF_DELIVERY_CONFIRM_DAYS,
  hasCourier,
  sellerMayDeclareDelivered,
  awaitingCustomerConfirmation,
  codMayBeMarkedPaid,
  payoutBlockedReason,
  pickupAddressFor,
};
