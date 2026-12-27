/**
 * Booking a courier shipment through Shiprocket.
 *
 * WHAT THIS REPLACES
 *   Shiprocket was only ever used to ASK for a price. To actually ship, the
 *   seller opened the Shiprocket dashboard, created the shipment by hand, then
 *   came back and typed the courier name and tracking number into ShopMaster.
 *   Two systems, the same data entered twice, and an AWB one typo away from
 *   being untrackable.
 *
 * THE CHAIN, verified against apidocs.shiprocket.in on 2026-08-30
 *
 *   1. POST /orders/create/adhoc     -> { order_id, shipment_id, awb_code: null }
 *   2. POST /courier/assign/awb      -> { shipment_id, courier_id? } gives the AWB
 *   3. POST /courier/generate/pickup -> { shipment_id: [id] } books the collection
 *   4. POST /orders/cancel           -> { ids: [order_id] }
 *
 *   Step 2 may be called without a courier_id, in which case Shiprocket picks.
 *   That is what happens here: the cheapest courier was already chosen when the
 *   customer was quoted, and forcing a different one now would mean charging
 *   for one courier and shipping with another.
 *
 * WHEN THIS RUNS
 *   Not at checkout. A courier is booked when the seller says the parcel is
 *   packed and ready, which is why a mistaken order can be cancelled with no
 *   courier ever involved. See controllers/sellerController.
 *
 * MONEY
 *   Every successful booking spends real money from the Shiprocket wallet and
 *   sends a real person to collect a real parcel. Nothing here is a dry run.
 */
const axios = require('axios');

const BASE_URL = 'https://apiv2.shiprocket.in/v1/external';

/** Shiprocket refuses a shipment without dimensions, so a parcel needs a size. */
const DEFAULT_PARCEL_CM = { length: 15, breadth: 12, height: 6 };

/**
 * How many references to try before giving up. Each cancelled shipment burns
 * one, so this is the number of times an order may be re-booked.
 */
const MAX_BOOK_ATTEMPTS = 5;

/** Their minimum billable weight; anything lighter is charged at this anyway. */
const MIN_WEIGHT_KG = 0.5;

let cachedToken = null;
let tokenExpiresAt = 0;

/** Auth tokens last ten days; this keeps one until shortly before it lapses. */
const getToken = async () => {
  if (cachedToken && Date.now() < tokenExpiresAt) return cachedToken;

  const { data } = await axios.post(
    `${BASE_URL}/auth/login`,
    {
      email: process.env.SHIPROCKET_API_EMAIL,
      password: process.env.SHIPROCKET_API_PASSWORD,
    },
    { timeout: 15000 }
  );

  if (!data || !data.token) throw new Error('Shiprocket did not return a token');

  cachedToken = data.token;
  tokenExpiresAt = Date.now() + 9 * 24 * 60 * 60 * 1000;
  return cachedToken;
};

const authHeaders = (token) => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${token}`,
});

/** yyyy-mm-dd hh:mm, the only format their order_date accepts. */
const formatOrderDate = (date) => {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date(date);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
};

/**
 * Creates the shipment, gets an AWB, and asks for a pickup.
 *
 * Returns a reason rather than throwing, so a failure leaves the order exactly
 * as it was and the seller can read what went wrong and retry.
 *
 * @param {object} order    the ShopMaster order (needs orderNumber, items, totals)
 * @param {object} address  the delivery address
 * @param {number} weightKg parcel weight
 */
/**
 * The reference WE send Shiprocket, which has to be unique in their system.
 *
 * Shiprocket keys on this string forever: once a shipment carrying it has been
 * cancelled, another with the same reference is refused outright. Two things
 * therefore need a suffix -
 *
 *   a re-booking after a cancel, which is `attempt`, and
 *   a REPLACEMENT parcel, which travels to the same customer for the same order
 *   number and would otherwise collide with the parcel it replaces.
 *
 * The order number stays at the front either way, because a human in the
 * Shiprocket panel reads this to work out which order they are looking at.
 */
const shipmentReference = (order, attempt = 1, prefixSuffix = null) => {
  const base = prefixSuffix ? `${order.orderNumber}-${prefixSuffix}` : order.orderNumber;
  return attempt > 1 ? `${base}-R${attempt}` : base;
};

const bookShipment = async (order, address, weightKg, attempt = 1, opts = {}) => {
  /*
   * WHERE THE RIDER GOES (20 Sep 2026). Shiprocket collects from a saved,
   * verified pickup address named by its nickname. The platform shop's is the
   * env default ('Primary'); every other seller's parcel must name THEIR
   * address (Seller.pickupAddress.shiprocketNickname, set by the admin after
   * adding it in Shiprocket → Company Setup → Pick Up Address). Without this,
   * a second seller's parcel sent a rider to the house shop - the fee charged,
   * nothing found, and the booking itself "succeeded".
   */
  const pickupLocation = opts.pickupLocation || process.env.SHIPROCKET_PICKUP_LOCATION || 'Primary';

  // sub_total is the goods only. Shiprocket does not compute it, and sending
  // the order total instead would declare the shipping fee as goods value.
  const subTotal = (opts.items || order.items.filter((i) => i.status !== 'cancelled'))
    .reduce((sum, i) => sum + i.price * i.quantity, 0);
  // Three for ₹1,000 is 333.33 each: the total is rounded once, never per piece.
  const goodsTotal = Math.round(subTotal * 100) / 100;

  /*
   * Who the parcel is FOR.
   *
   * This read address.label, which is the address's nickname - "Home",
   * "Office", "Relative (test delivery)". So the courier was handed that as the
   * recipient's name and a rider arrived asking for "Home". The customer's own
   * name is on the order; the nickname is only a fallback for old orders where
   * it was never populated.
   */
  const recipient = String(
    order.customerId?.name || address.label || 'Customer'
  ).trim();
  const [firstName, ...restOfName] = recipient.split(' ');

  const payload = {
    /*
     * Our own reference. Shiprocket returns ITS order id separately, and that
     * is the one every later call needs.
     *
     * WHY IT IS NOT JUST THE ORDER NUMBER
     *   Shiprocket keys on this string, so once a shipment is cancelled there,
     *   creating another with the same reference is refused - "order is in
     *   cancelled state". That made a cancelled shipment PERMANENT: the order
     *   could never be shipped again, by us or by anyone, and the seller was
     *   left with a paid order and no way to send it.
     *
     *   A cancel is an ordinary thing - wrong address, wrong parcel, a courier
     *   the seller changed their mind about - so re-booking has to work. Each
     *   attempt after the first carries a suffix, which Shiprocket accepts as a
     *   new order while a human still reads the order number at the front.
     */
    order_id: shipmentReference(order, attempt, opts.reference),
    order_date: formatOrderDate(order.createdAt || new Date()),
    pickup_location: pickupLocation,

    billing_customer_name: firstName || 'Customer',
    billing_last_name: restOfName.join(' '),
    billing_address: address.street,
    billing_address_2: address.landmark || '',
    billing_city: address.city,
    billing_pincode: address.zipCode,
    billing_state: address.state,
    billing_country: address.country || 'India',
    /*
     * The address to reach the CUSTOMER on.
     *
     * An Address has no email field, so `address.email` was always undefined
     * and this fell through to the shop's own no-reply address on every
     * shipment - visible in Shiprocket as the buyer's email. Any notice the
     * courier sends goes to a mailbox nobody reads.
     *
     * (Fixing the SENDGRID_FROM_EMAIL name earlier only corrected which wrong
     * address it used. The customer's real one is on the order.)
     */
    billing_email:
      order.customerId?.email || address.email || process.env.BREVO_FROM_EMAIL,
    billing_phone: address.phoneNumber,
    shipping_is_billing: true,

    /*
     * What is actually IN the box. `opts.items` exists for a replacement, where
     * only the item being exchanged travels - declaring the whole original
     * order would tell the courier a parcel holds goods that are still sitting
     * with the customer, and that declaration is what an insurance claim and a
     * customs-style check both read.
     */
    order_items: (opts.items || order.items.filter((i) => i.status !== 'cancelled'))
      .map((i) => ({
        name: i.name,
        sku: String(i.productId?.sku || i.productId?._id || i.productId),
        units: i.quantity,
        selling_price: Math.round(i.price * 100) / 100,
      })),

    /*
     * A REPLACEMENT is never collected for again. The customer paid for this
     * item once - on a COD order the cash was handed over at the first
     * delivery - and sending the second parcel as COD would have a rider ask
     * for the money a second time. `opts.prepaid` is how the exchange says so.
     */
    payment_method: opts.prepaid || order.paymentMethod !== 'cod' ? 'Prepaid' : 'COD',
    shipping_charges: order.shippingCharges || 0,
    sub_total: goodsTotal,

    ...DEFAULT_PARCEL_CM,
    weight: Math.max(weightKg, MIN_WEIGHT_KG),
  };

  try {
    const token = await getToken();

    // `opts.existing`: a shipment an earlier try left without a courier. It is
    // finished, not made again - two shipments for one parcel is two pickups.
    const { data: created } = opts.existing
      ? { data: { order_id: opts.existing.externalOrderId, shipment_id: opts.existing.shipmentId } }
      : await axios.post(
          `${BASE_URL}/orders/create/adhoc`,
          payload,
          { headers: authHeaders(token), timeout: 20000 }
        );

    if (!created || !created.shipment_id) {
      const why = String(created?.message || '');

      /*
       * A reference Shiprocket has seen before. This is what a cancelled
       * shipment leaves behind: the order number is spent, and every later
       * attempt is refused with "order is in cancelled state" - which would
       * make one cancel permanent. Try again under the next suffix instead.
       */
      if (/cancel|already|exist|duplicate/i.test(why) && attempt < MAX_BOOK_ATTEMPTS) {
        return bookShipment(order, address, weightKg, attempt + 1, opts);
      }

      return { ok: false, reason: why || 'Shiprocket did not create the shipment' };
    }

    // The shipment exists from here on, so a later failure is reported WITH the
    // ids - otherwise a half-booked shipment would be invisible to the seller.
    const ids = {
      externalOrderId: String(created.order_id),
      shipmentId: String(created.shipment_id),
    };

    /*
     * WHICH COURIER CARRIES IT.
     *
     * This used to send only the shipment_id, which leaves the choice to
     * Shiprocket - and Shiprocket does not choose the cheapest. Measured on a
     * real booking, 302019 to 302019: the customer had been quoted ₹71.36
     * (Xpressbees, the cheapest serviceable courier), and Shiprocket assigned
     * DTDC Surface and charged ₹98.90. Nearly 40% more, on every order, with
     * nothing on any screen to show it.
     *
     * The quote and the booking have to agree, so the cheapest serviceable
     * courier is looked up and its id is sent. If that lookup fails the old
     * behaviour stands - a shipment on a dearer courier still beats no
     * shipment at all - but the normal path now books what was quoted.
     */
    let preferredCourierId = null;
    try {
      const { data: rates } = await axios.get(
        `${BASE_URL}/courier/serviceability`,
        {
          headers: authHeaders(token),
          timeout: 20000,
          params: {
            // From the shop that is sending: the cheapest courier out of the house
            // shop's lane is not the cheapest out of theirs.
            pickup_postcode: opts.pickupPincode || process.env.SHIPROCKET_PICKUP_PINCODE,
            delivery_postcode: address.zipCode,
            weight: Math.max(weightKg, MIN_WEIGHT_KG),
            cod: order.paymentMethod === 'cod' ? 1 : 0,
          },
        }
      );

      const couriers = rates?.data?.available_courier_companies || [];
      const cheapest = couriers
        .filter((c) => c.courier_company_id && Number.isFinite(Number(c.rate)))
        .sort((a, b) => Number(a.rate) - Number(b.rate))[0];

      if (cheapest) preferredCourierId = cheapest.courier_company_id;
    } catch {
      // Leave it to Shiprocket rather than fail the booking over a price check.
    }

    /*
     * Asking for a specific courier can be REFUSED even when the rate check
     * just offered it - "Given courier not serviceable", seen on a real
     * booking. Serviceability answers for a route and a weight; assignment
     * answers for this parcel, and the two do not always agree.
     *
     * So the preference is exactly that, a preference: ask for the cheapest,
     * and if that is refused ask again with no courier named rather than
     * leaving the seller with a shipment that has no AWB. A dearer courier
     * still beats a parcel nobody collects.
     */
    const assignAwb = async (courierId) => {
      const { data } = await axios.post(
        `${BASE_URL}/courier/assign/awb`,
        courierId
          ? { shipment_id: created.shipment_id, courier_id: courierId }
          : { shipment_id: created.shipment_id },
        { headers: authHeaders(token), timeout: 20000 }
      );
      return data?.response?.data || {};
    };

    let awb = null;
    let courierName = null;
    try {
      let res = {};
      try {
        res = await assignAwb(preferredCourierId);
      } catch (preferredErr) {
        if (!preferredCourierId) throw preferredErr;
        console.warn(
          'Shiprocket refused the cheapest courier, letting it choose:',
          preferredErr.response?.data?.message || preferredErr.message
        );
        res = await assignAwb(null);
      }

      awb = res.awb_code || null;
      courierName = res.courier_name || null;
    } catch (awbErr) {
      const why = String(awbErr.response?.data?.message || '');

      /*
       * THE SPENT REFERENCE, and it does not announce itself where you expect.
       *
       * /orders/create/adhoc is idempotent on our order_id: given a reference
       * it has seen, it returns the EXISTING order rather than failing. So a
       * cancelled shipment comes back looking like a fresh, successful create -
       * and the truth only surfaces one call later, when the AWB request says
       * "order is in cancelled state".
       *
       * That is the moment to start again under the next suffix. Retrying at
       * the create, which is where it looks like it belongs, does nothing at
       * all - the create never failed.
       */
      if (/cancel|already|exist|duplicate/i.test(why) && attempt < MAX_BOOK_ATTEMPTS) {
        return bookShipment(order, address, weightKg, attempt + 1, { ...opts, existing: null });
      }

      return {
        ok: false,
        ...ids,
        reason:
          why ||
          'Shipment created but no courier would take it. Check the wallet balance and pickup address.',
      };
    }

    if (!awb) {
      return {
        ok: false,
        ...ids,
        reason: 'Shipment created but no AWB was issued. Check the wallet balance.',
      };
    }

    // A pickup that fails is worth reporting but not worth failing the booking
    // over: the shipment and AWB exist, and a pickup can be re-requested.
    let pickupScheduled = true;
    try {
      await axios.post(
        `${BASE_URL}/courier/generate/pickup`,
        { shipment_id: [created.shipment_id] },
        { headers: authHeaders(token), timeout: 20000 }
      );
    } catch {
      pickupScheduled = false;
    }

    return {
      ok: true,
      provider: 'shiprocket',
      ...ids,
      courierName,
      trackingNumber: awb,
      trackingUrl: `https://shiprocket.co/tracking/${awb}`,
      pickupScheduled,
    };
  } catch (err) {
    const why = String(err.response?.data?.message || err.message || '');

    // Shiprocket refuses a spent reference with a 4xx, which lands here rather
    // than in the branch above. Same cause, same cure: try the next suffix.
    if (/cancel|already|exist|duplicate/i.test(why) && attempt < MAX_BOOK_ATTEMPTS) {
      return bookShipment(order, address, weightKg, attempt + 1, opts);
    }

    return { ok: false, reason: why || 'Shiprocket booking failed' };
  }
};

/**
 * Cancels a shipment before the courier collects it.
 *
 * Shiprocket allows this while the shipment is awaiting AWB, label or pickup.
 * Once it has been picked up the answer is no, which is the honest boundary.
 */
const cancelShipment = async (externalOrderId) => {
  try {
    const token = await getToken();
    const { data } = await axios.post(
      `${BASE_URL}/orders/cancel`,
      { ids: [Number(externalOrderId)] },
      { headers: authHeaders(token), timeout: 20000 }
    );

    // Their cancel returns 200 with a message either way, so the status alone
    // does not tell you whether it worked.
    const message = String(data?.message || '');
    if (/cannot|already|not allowed/i.test(message)) {
      return { ok: false, reason: message };
    }
    return { ok: true, message: message || 'Cancelled' };
  } catch (err) {
    return {
      ok: false,
      reason: err.response?.data?.message || err.message || 'Could not cancel the shipment',
    };
  }
};


/**
 * What the courier says about a parcel right now.
 *
 * WHY WE ASK RATHER THAN ONLY LISTEN
 *   The webhook is a single delivery attempt to a server that sleeps on a free
 *   Render plan. Miss the one event that says "delivered" and nothing else ever
 *   notices: the parcel stays 'shipped' forever, the return window never opens,
 *   and that seller is simply never paid - with nothing on any screen to
 *   explain it. So the reconciler asks as well as listening.
 *
 * The shape below was read off a real response for our own AWB rather than
 * guessed, and matches what Shiprocket's own MCP server reads:
 *   tracking_data.shipment_track[0]        current_status, current_status_id,
 *                                          edd, delivered_date, pod, courier_name
 *   tracking_data.shipment_track_activities  newest first: date, activity, location
 *   tracking_data.ndr                      reason, attempts - a failed delivery
 *   tracking_data.npr                      reason, attempts - never COLLECTED
 *
 * @returns {{ok: boolean, reason?: string, ...}}
 */
const trackByAwb = async (awb) => {
  try {
    const token = await getToken();
    const { data } = await axios.get(
      `${BASE_URL}/courier/track/awb/${encodeURIComponent(awb)}`,
      { headers: authHeaders(token), timeout: 20000 }
    );

    const t = data?.tracking_data;
    if (!t) return { ok: false, reason: 'No tracking data returned' };

    // They report a bad AWB inside a 200, not as an HTTP error.
    if (t.error) return { ok: false, reason: String(t.error) };

    const track = Array.isArray(t.shipment_track) ? t.shipment_track[0] : null;
    const activities = Array.isArray(t.shipment_track_activities)
      ? t.shipment_track_activities
      : [];

    return {
      ok: true,
      status: track?.current_status || null,
      statusId: Number(track?.current_status_id) || null,
      courierName: track?.courier_name || null,
      // Their empty value is "" and "NA", neither of which is a date.
      deliveredDate: track?.delivered_date || null,
      etd: t.etd || track?.edd || null,
      at: track?.updated_time_stamp || activities[0]?.date || null,

      /*
       * Proof of delivery - a signature or photo. This is the evidence an admin
       * needs to settle "it says delivered but nothing came", and it turns out
       * to arrive with ordinary tracking rather than needing anything special
       * switched on. "Not Available" is their word for none yet.
       */
      pod: track?.pod && track.pod !== 'Not Available' ? track.pod : null,

      /** Why a delivery failed, and how many times it has been tried. */
      ndrReason: t.ndr?.reason || null,
      ndrAttempts: Number(t.ndr?.attempts) || 0,

      /** Why the parcel was never COLLECTED. A different problem entirely. */
      nprReason: t.npr?.reason || null,
      nprAttempts: Number(t.npr?.attempts) || 0,

      scans: activities
        .filter((a) => a.activity)
        .map((a) => ({
          at: a.date && !Number.isNaN(Date.parse(a.date)) ? new Date(a.date) : null,
          activity: String(a.activity),
          location: a.location ? String(a.location) : null,
        })),
    };
  } catch (err) {
    return {
      ok: false,
      reason: err.response?.data?.message || err.message || 'Could not reach the courier',
    };
  }
};

module.exports = { bookShipment, cancelShipment, trackByAwb, getToken, shipmentReference };
