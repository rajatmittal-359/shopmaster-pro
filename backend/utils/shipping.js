/**
 * Delivery pricing - the single place shipping is calculated.
 *
 * Both checkout paths (COD in customerController, prepaid in
 * razorpayController) call this. They each used to carry their own copy of the
 * courier-selection logic, which is how the two ended up quoting differently
 * for the same basket.
 *
 * FREE SHIPPING
 *   A product can be marked `freeShipping`, meaning the seller absorbs the
 *   delivery cost. In a mixed basket only the items that are NOT free-shipping
 *   count towards the billable weight, so a free-shipping item genuinely rides
 *   along at the seller's expense rather than quietly making the rest dearer.
 *   If every item in the basket is free-shipping, delivery is zero and the
 *   courier is never called.
 */
const Seller = require('../models/Seller');
const shiprocketService = require('./shiprocketService');
const borzo = require('./borzo');
const ist = require('./ist');
const geo = require('./geo');
// Called through the module object so tests can stand in for the admin's document.
const settings = require('./liveSettings');
const { effectivePrice } = require('./discount');

/**
 * Charged when the courier API cannot be reached.
 *
 * This used to be a flat Rs100, which was BELOW every out-of-town rate. Every
 * order that hit the fallback was under-charged and the platform absorbed the
 * difference - Rs70 on a ring to Bengaluru, Rs234 on a showpiece to Mumbai.
 *
 * But a flat rate was wrong in the other direction too. Delivering inside
 * Jaipur, where the shop is, costs roughly half what the same parcel costs
 * across the country. The delivery pincode is still known when the courier API
 * is down, so the fallback uses it: same-city parcels get the local band.
 *
 * Measured against the live Shiprocket API on 2026-08-30, pickup 302019,
 * cheapest courier per destination:
 *
 *              Jaipur (local)   worst of Delhi/Mumbai/Bengaluru/Guwahati
 *     0.5 kg   Rs71             Rs123
 *     1   kg   Rs113            Rs214
 *     2   kg   Rs128            Rs367
 *     3   kg   Rs131            Rs509
 *     5   kg   Rs200            Rs841
 *
 * Each band sits just above the worst price observed for it, because the
 * fallback only fires during an outage: under-charging is a guaranteed loss on
 * every such order, while over-charging is an occasional annoyance on a few.
 *
 * Above 5 kg the sample is thin and real rates were not monotonic, so the last
 * band is extrapolated. Re-measure before stocking genuinely heavy goods; the
 * catalogue's heaviest item today is 1.2 kg.
 */
const FALLBACK_BANDS = {
  local: [
    { upToKg: 0.5, price: 80 },
    { upToKg: 1, price: 125 },
    { upToKg: 2, price: 140 },
    { upToKg: 3, price: 150 },
    { upToKg: 5, price: 220 },
  ],
  national: [
    { upToKg: 0.5, price: 125 },
    { upToKg: 1, price: 215 },
    { upToKg: 2, price: 370 },
    { upToKg: 3, price: 510 },
    { upToKg: 5, price: 845 },
  ],
};

/** Added per kilogram beyond the heaviest measured band. */
const FALLBACK_PER_EXTRA_KG = { local: 25, national: 50 };

/**
 * Same city as the pickup warehouse.
 *
 * The first three digits of an Indian PIN identify the sorting district, so
 * sharing them with the pickup pincode is a good proxy for "local" without
 * hard-coding a list of Jaipur pincodes.
 */
const isLocalDelivery = (deliveryPincode, pickupPincode) => {
  // 2.84: "local" is local TO THE SELLER WHO SHIPS. Same-day is a rider on a
  // bike, so it only exists when that seller and the customer share a city -
  // asking the env here would offer a Kolkata seller's Kolkata buyer nothing,
  // and offer same-day on a parcel that starts 1,000 km away. The env default
  // stays for callers that have no seller (fallback pricing, dev data).
  const pickup = String(pickupPincode || process.env.SHIPROCKET_PICKUP_PINCODE || '');
  const delivery = String(deliveryPincode || '');
  if (pickup.length < 3 || delivery.length < 3) return false;
  return pickup.slice(0, 3) === delivery.slice(0, 3);
};

/**
 * Everything that can be known about same-day WITHOUT asking Borzo.
 *
 * WHY IT IS ITS OWN FUNCTION (15 Oct 2026)
 *   Checkout decides same-day, but the shopper decides on the PRODUCT page -
 *   Amazon and Flipkart both put the delivery promise beside the price, and
 *   ours said nothing there. The product page can answer every question except
 *   the price, and it never needs the price.
 *
 *   Four cheap gates, none of them a network call. Writing them a second time
 *   in the route would make two rules out of one, and the one that drifted
 *   would be the one promising a shopper something the checkout then refuses.
 *   So both callers import this.
 *
 * WHAT IS NOT HERE
 *   The basket-level gates - a second seller, a quote that came back empty -
 *   because a product page has no basket. And the price, which is Borzo's to
 *   give and nobody else's to guess.
 *
 * @param {object}  o
 * @param {object|null} o.pickupPoint      from borzo.sameDayPickupFor
 * @param {string|null} o.pickupPin        the seller's own PIN, null for the house shop
 * @param {string}  o.deliveryPincode
 * @param {boolean} o.madeToOrder          not on a shelf, so no rider can collect it today
 * @param {boolean|undefined} o.sameDayEnabled  the admin switch; undefined means on
 * @param {boolean|null|undefined} o.local a real distance, when the caller has
 *        one (`withinLocalRadius`). null or undefined falls back to the PIN proxy.
 */
const sameDayPossible = ({ pickupPoint, pickupPin, deliveryPincode, madeToOrder, sameDayEnabled, local }) => {
  if (madeToOrder) return false;
  // No pickup on file is a reason not to offer it, never a reason to send the
  // rider to somebody else's shop.
  if (!pickupPoint) return false;
  /*
   * Two points beat three digits (15 Oct 2026). The prefix was wrong both
   * ways: 305601 to 305901 is 90km and shared a prefix, while the house shop
   * in 302019 was refused Chomu 303702 - 32km, and Borzo quotes it at Rs 445.
   * `local` is the measured answer when the caller could get one; the prefix
   * stays for the callers and the moments that cannot.
   */
  if (!(typeof local === 'boolean' ? local : isLocalDelivery(deliveryPincode, pickupPin))) return false;
  // The admin's switch (Settings → Switches). Only an explicit false turns it
  // off - an absent document must not silently withdraw a live feature.
  if (sameDayEnabled === false) return false;
  return true;
};

/** Beyond this, a motorbike is the wrong answer and Borzo should not be asked. */
const LOCAL_RADIUS_KM = 50;

/**
 * Is this PIN near enough to the seller to be worth asking a courier about?
 *
 *   true  - within the radius
 *   false - too far; no courier call is made at all
 *   null  - NOBODY KNOWS. The seller has no point yet, or the PIN could not be
 *           placed, or OpenStreetMap is down. The caller keeps the PIN proxy:
 *           a map we could not read must never withdraw a live offer.
 *
 * The seller's point comes from `backfillSellerLocations` (2dsphere indexed on
 * `pickupAddress.location`); the customer's comes from the PIN alone, cached
 * forever in `geocodecaches` because a PIN does not move. 50km is generous on
 * purpose - Borzo decides, this only stops the pointless questions.
 */
const withinLocalRadius = async (seller, deliveryPincode, opts = {}) => {
  const coords = seller?.pickupAddress?.location?.coordinates;
  if (!Array.isArray(coords) || coords.length !== 2) return null;

  const pin = String(deliveryPincode || '').trim();
  if (!/^\d{6}$/.test(pin)) return null;

  const there = await geo.geocodeAddress({ pincode: pin }, opts).catch(() => null);
  if (!there) return null;

  const km = geo.haversineKm({ lat: coords[1], lng: coords[0] }, there);
  return km <= (opts.radiusKm || LOCAL_RADIUS_KM);
};

/**
 * What to charge for `weightKg` to `deliveryPincode` when no quote is available.
 * "Local" is local to the shop that sends it; without its PIN, to the house shop.
 */
const fallbackPrice = (weightKg, deliveryPincode, pickupPincode) => {
  const zone = isLocalDelivery(deliveryPincode, pickupPincode) ? 'local' : 'national';
  const bands = FALLBACK_BANDS[zone];

  const band = bands.find((b) => weightKg <= b.upToKg);
  if (band) return band.price;

  const heaviest = bands[bands.length - 1];
  const extraKg = Math.ceil(weightKg - heaviest.upToKg);
  return heaviest.price + extraKg * FALLBACK_PER_EXTRA_KG[zone];
};

/** Assumed weight for a product that has none recorded. */
const DEFAULT_ITEM_WEIGHT = 0.5;

/** Reads the weight of one cart line, whether populated or plain. */
const weightOf = (item) => {
  const product = item.productId && item.productId.weight !== undefined ? item.productId : item;
  return (product.weight || DEFAULT_ITEM_WEIGHT) * (item.quantity || 1);
};

/** The product behind a cart line, whether it is populated or plain. */
const productOf = (item) =>
  item.productId && typeof item.productId === 'object' ? item.productId : item;

/**
 * True when this line costs the customer nothing to deliver.
 *
 * Two ways that happens, and they are an OR:
 *   the PRODUCT is marked free - a seller pricing one item differently;
 *   the SELLER absorbs delivery on everything they sell.
 *
 * The second exists because a seller who has made that decision should not have
 * to tick every product they own, and every new one forever. Because it is an
 * OR, turning the seller-wide switch off never silently starts charging for an
 * item somebody had deliberately made free.
 *
 * @param {object} item
 * @param {Set<string>} freeSellers  seller ids who absorb delivery
 */
const isFreeShipping = (item, freeSellers = new Set()) => {
  const product = productOf(item);
  if (product.freeShipping === true) return true;
  return freeSellers.has(String(product.sellerId || ''));
};

/**
 * Which of the sellers in this basket pay the delivery themselves.
 *
 * One query for the whole basket rather than one per line. A failure here bills
 * normally rather than throwing: a courier lookup that cannot see a preference
 * should quote a price, not break a checkout.
 */
const freeShippingSellers = async (cartItems) => {
  const ids = [
    ...new Set(
      cartItems
        .map((item) => productOf(item).sellerId)
        .filter(Boolean)
        .map(String)
    ),
  ];
  if (!ids.length) return new Set();

  try {
    const sellers = await Seller.find({
      userId: { $in: ids },
      offersFreeShipping: true,
    }).select('userId offersFreeShipping');

    /*
     * The flag is checked again on what came back, not just asked for in the
     * query.
     *
     * Getting this wrong costs money in one direction only: a seller wrongly
     * treated as free-shipping means the courier is paid and nobody was
     * charged. That is worth one more comparison - it is free, and it does not
     * depend on the query having been read the way it was meant.
     */
    return new Set(
      sellers
        .filter((seller) => seller.offersFreeShipping === true)
        .map((seller) => String(seller.userId))
    );
  } catch (err) {
    console.error('Could not read seller shipping preferences:', err.message);
    return new Set();
  }
};

/**
 * Quotes delivery for a basket.
 *
 * @param {Array}  cartItems  cart lines, each with a populated productId
 * @param {object} address    delivery address, needs zipCode
 * @param {boolean} isCOD     true adds the courier's cash-handling fee
 * @returns {{shippingCharges: number, shippingCourier: string, freeShipping: boolean}}
 */
/**
 * The admin's "free delivery on orders above ₹X" (Settings → Switches, plan
 * 2.16). Stored since 13 Sep, enforced from 15 Sep: a threshold the API did
 * not read was a promise on a settings page and nothing at checkout. The
 * basket is valued at the price the customer pays (sale price while a sale
 * runs), before coupons - Amazon and Flipkart count the same way, so a
 * coupon never pushes a basket back under the line after it was shown free.
 *
 * @returns {Promise<number>} the threshold, 0 when there is none
 */
const freeAboveThreshold = async () => {
  const live = await settings.liveSettings();
  return Number(live?.shop?.freeShippingAbove) || 0;
};

const basketValue = (cartItems) =>
  cartItems.reduce((sum, item) => sum + effectivePrice(productOf(item)).price * (item.quantity || 1), 0);

/**
 * Where each seller's parcel starts (2.54, 21 Sep 2026). The first outside
 * seller's checkout quoted Jaipur→Nasirabad for a Nasirabad shop, because the
 * rate call always used the house shop's pincode while the BOOKING already
 * went per seller. One query for the basket: userId → pickup pincode; the
 * house shop and anyone without a pincode on file keep the env default.
 */
const pickupPincodes = async (sellerIds) => {
  const map = new Map();
  if (!sellerIds.length) return map;
  try {
    const sellers = await Seller.find({ userId: { $in: sellerIds } }).select('userId isPlatformOwned pickupAddress.pincode');
    for (const s of sellers || []) {
      const pin = s.isPlatformOwned ? null : String(s.pickupAddress?.pincode || '').trim();
      if (pin && /^\d{6}$/.test(pin)) map.set(String(s.userId), pin);
    }
  } catch (err) {
    console.error('pickup pincode lookup failed - quoting from the default pickup:', err.message);
  }
  return map;
};

/** One rate call for one seller's lines; the cheapest courier of what came back. */
const quoteParcel = async (lines, address, isCOD, pickupPincode) => {
  const weight = lines.reduce((sum, item) => sum + weightOf(item), 0);
  // One silent answer prices one parcel, not the basket (27 Dec 2026): thrown
  // on, it had two shops' parcels charged as one.
  const shippingData = await shiprocketService.getShippingRate(address.zipCode, weight, isCOD, pickupPincode ? { pickupPincode } : {}).catch((err) => {
    console.error('Shipping rate not available:', err.message);
    return null;
  });
  const couriers =
    (shippingData && shippingData.data && shippingData.data.available_courier_companies) ||
    (shippingData && shippingData.available_courier_companies) ||
    [];
  if (couriers.length === 0) return { weight, charge: fallbackPrice(weight, address.zipCode, pickupPincode), courier: 'Standard Shipping', fallback: true };
  const rateOf = (c) => c.freight_charge || c.rate || c.total_charge || 0;
  const cheapest = couriers.reduce((min, curr) => (rateOf(curr) < rateOf(min) ? curr : min));
  const codFee = isCOD ? cheapest.cod_charges || cheapest.cod_charge || 0 : 0;
  return { weight, charge: rateOf(cheapest) + codFee, courier: cheapest.courier_name || cheapest.courier_company_id || 'Shiprocket', fallback: false };
};

const calculateShipping = async (cartItems, address, isCOD) => {
  const freeSellers = await freeShippingSellers(cartItems);
  const billable = cartItems.filter((item) => !isFreeShipping(item, freeSellers));

  // Nothing to bill for: every item carries its own delivery.
  if (billable.length === 0) {
    return {
      shippingCharges: 0,
      shippingCourier: 'Free delivery',
      freeShipping: true,
    };
  }

  const freeAbove = await freeAboveThreshold();
  if (freeAbove > 0 && basketValue(cartItems) >= freeAbove) {
    return {
      shippingCharges: 0,
      shippingCourier: 'Free delivery',
      freeShipping: true,
      freeAbove,
    };
  }

  const totalWeight = billable.reduce((sum, item) => sum + weightOf(item), 0);

  // One parcel per seller: grouped by who ships it, quoted from where they ship.
  const groups = new Map();
  for (const item of billable) {
    const key = String(productOf(item).sellerId || '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const origins = await pickupPincodes([...groups.keys()].filter(Boolean));

  try {
    const parcels = await Promise.all(
      [...groups.entries()].map(([sellerId, lines]) => quoteParcel(lines, address, isCOD, origins.get(sellerId)))
    );
    if (parcels.some((p) => p.fallback)) console.warn('Shiprocket: no couriers for at least one parcel - weight fallback used for it');
    const shippingCharges = Math.round(parcels.reduce((sum, p) => sum + p.charge, 0));
    const shippingCourier = parcels.length === 1 ? parcels[0].courier : `${parcels.length} parcels · ${[...new Set(parcels.map((p) => p.courier))].join(', ')}`;
    return { shippingCharges, shippingCourier, freeShipping: false };
  } catch (err) {
    // Never block a checkout because the courier API is down; charge the
    // weight band instead, which is priced not to lose money.
    console.error('Shipping calculation failed:', err.message);
    return {
      shippingCharges: fallbackPrice(totalWeight, address.zipCode),
      shippingCourier: 'Standard Shipping',
      freeShipping: false,
    };
  }
};

/**
 * Turns a courier's arrival time into words a customer can act on.
 *
 * Saying "Today" is only true if the arrival really falls on today's date. An
 * order placed at 2am can be quoted an arrival a few hours later, which is
 * still today - but one placed at 11pm is usually quoted for tomorrow, and
 * calling that "Today by 9am" would be a promise the courier never made.
 */
const describeArrival = (arrivalBy) => {
  if (!arrivalBy) return 'Today';

  // Every string here is built in IST (utils/ist): the box runs UTC, and an
  // unzoned format told the customer 10:32 pm for a 04:02 am arrival.
  const time = ist.istTime(arrivalBy);

  const now = new Date();
  const arrivalDay = ist.istDayKey(arrivalBy);
  if (arrivalDay === ist.istDayKey(now)) return `Today by ${time}`;
  if (arrivalDay === ist.istDayKey(new Date(now.getTime() + 86400000))) return `Tomorrow by ${time}`;

  return `By ${ist.istDate(arrivalBy)}, ${time}`;
};

/**
 * Every way this basket can be delivered to this address.
 *
 * Standard always appears. Same-day appears only when the address is in the
 * same city AND Borzo will actually take it - it prices by distance and
 * declines addresses it cannot reach, so the offer is never a guess.
 *
 * A free-shipping basket stays free on standard delivery, but same-day is a
 * genuine extra cost the seller did not promise to absorb, so it is charged.
 *
 * @returns {Array<{id, label, price, courier, etaText, arrivalBy}>}
 */
const getDeliveryOptions = async (cartItems, address, isCOD) => {
  const standard = await calculateShipping(cartItems, address, isCOD);

  // A made-to-order line moves the whole basket's date (utils/dispatch): the
  // customer sees the longer wait here, before paying, not in a mail after.
  const dispatch = require('./dispatch');
  const lead = dispatch.leadDaysOf(cartItems);
  const extra = Math.max(0, lead - dispatch.defaultDays());
  const days = `${2 + extra}-${3 + extra} days${extra ? ' · made to order' : ''}`;

  /*
   * A DATE, not a speed (Baymard: 41% of sites say "2-3 days" where the
   * customer wanted "Thursday"; the date is the detail they look for first,
   * 20 Sep 2026). The same estimate the product page's PIN check shows -
   * seller's ready-to-ship days + the courier's transit for this PIN - so the
   * order carries a promised date from the moment it is placed
   * (`deliveryPromisedBy`), and the order page can answer "when" before the
   * courier has even scanned it. The courier's own ETD replaces it once the
   * parcel moves. If the estimate cannot be had (courier API down), the words
   * fall back to the day range and no date is promised.
   */
  let standardArrival = null;
  let standardEta = standard.freeShipping ? `Free delivery, ${days}` : days;
  try {
    // One promise for the whole basket = the LATEST parcel (2.58): each seller's
    // transit runs from their own pickup pincode (2.54); the house shop and
    // anyone without one use the default. Amazon shows the latest date too
    // when a basket splits into shipments.
    const sellerIds = [...new Set(cartItems.map((item) => productOf(item).sellerId).filter(Boolean).map(String))];
    const origins = await pickupPincodes(sellerIds);
    const pins = [...new Set(sellerIds.map((id) => origins.get(id) || null))];
    if (!pins.length) pins.push(null);
    const ests = await Promise.all(pins.map((pin) => require('./deliveryEstimate').estimateDelivery(address.zipCode, { dispatchDays: lead, ...(pin ? { pickupPincode: pin } : {}) })));
    const dated = ests.filter((e) => e?.serviceable && e.deliveryBy).sort((a, b) => (a.deliveryBy < b.deliveryBy ? 1 : -1));
    const est = dated[0] || ests[0];
    if (est?.serviceable && est.deliveryBy) {
      standardArrival = new Date(`${est.deliveryBy}T23:59:59+05:30`);
      const dayText = standardArrival.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
      standardEta = `${standard.freeShipping ? 'Free delivery · ' : ''}By ${dayText}${extra ? ' · made to order' : ''}`;
    }
  } catch (err) {
    console.error('standard delivery estimate unavailable, quoting days instead:', err.message);
  }

  const options = [
    {
      id: 'standard',
      label: 'Standard Delivery',
      price: standard.shippingCharges,
      courier: standard.shippingCourier,
      etaText: standardEta,
      arrivalBy: standardArrival,
    },
  ];

  // Nothing made to order goes same-day - it is not made yet.
  if (extra > 0) return options;

  /*
   * WHOSE shop is this rider going to? (2.84, 2 Oct 2026)
   *
   * Same-day is one rider, one pickup, one drop - so it only exists when ONE
   * seller is shipping and that seller shares a city with the customer. The
   * basket already splits per seller for standard shipping (2.54); the
   * deliveryOption does not, it sits on the order. So a basket from two shops
   * is simply not offered same-day, rather than being collected from whichever
   * of them the env happens to name.
   *
   * Amazon and Flipkart both split a basket by seller and let the speed differ
   * per shipment; doing that here means moving deliveryOption onto the
   * fulfilment, which is WHAT-IS-LEFT 2.84b and needs the checkout to change
   * too. Not offering is the honest half of it, and it is what those sites do
   * for a shipment that cannot have the speed.
   *
   * A line with no sellerId at all (dev fixtures, the oldest orders) keeps the
   * configured pickup - the only one we know - which is exactly today's
   * behaviour, not a new fallback.
   */
  const shippingSellers = [...new Set(cartItems.map((item) => productOf(item).sellerId).filter(Boolean).map(String))];
  if (shippingSellers.length > 1) return options;

  let pickupPoint;
  let pickupPin;
  if (shippingSellers.length === 1) {
    const seller = await Seller.findOne({ userId: shippingSellers[0] })
      .select('isPlatformOwned pickupAddress')
      .lean()
      .catch(() => null);
    pickupPoint = borzo.sameDayPickupFor(seller);
    pickupPin = seller?.isPlatformOwned ? null : seller?.pickupAddress?.pincode;
  }

  /*
   * The four cheap gates, in one place the product page reads too
   * (`sameDayPossible`): a shelf, a pickup, the same city, the switch. None of
   * them is a network call, so an out-of-town address still never reaches
   * Borzo. `liveSettings` is held in memory behind a TTL, so reading it here
   * costs nothing either.
   */
  const live = await settings.liveSettings();
  const possible = sameDayPossible({
    pickupPoint: shippingSellers.length === 1 ? pickupPoint : {},
    pickupPin,
    deliveryPincode: address.zipCode,
    // The basket's own made-to-order check already ran above, as `extra`.
    madeToOrder: false,
    sameDayEnabled: live?.shop?.sameDayEnabled,
  });
  if (!possible) return options;

  const billableWeight = cartItems.reduce((sum, item) => sum + weightOf(item), 0);
  const sameDay = await borzo.quoteSameDay(address, billableWeight, pickupPoint);

  if (!sameDay) {
    /*
     * Same-day is set up but pointed at the simulator, so it is coming rather
     * than gone. Saying so is more useful than silence - it tells a Jaipur
     * customer this shop intends to deliver locally - as long as it cannot be
     * BOUGHT. Hence `available: false`, a distinct id, and the filter in
     * priceDeliveryOption: three separate reasons a request naming it cannot
     * turn into an order.
     *
     * It removes itself. The day BORZO_ENV becomes production this branch is
     * not reached, the real option appears, and nobody has to remember to
     * delete a hardcoded promise.
     */
    if (borzo.isPending()) {
      options.push({
        id: 'same_day_soon',
        label: 'Same-day delivery',
        note: 'Coming soon in Jaipur',
        price: null,
        courier: null,
        etaText: null,
        arrivalBy: null,
        available: false,
      });
    }
    return options;
  }

  /*
   * There is no wallet check here any more (12 Oct 2026).
   *
   * There used to be: `borzo.canAfford(sameDay.price)`, which hid same-day
   * when the balance could not cover it. Borzo's API has no balance to read -
   * the reasoning is kept in full in `utils/borzo`, above the module exports -
   * so the check could only ever answer "unknown", and "unknown" never hid
   * anything. Deleting it changes no behaviour; it removes a guarantee the
   * code appeared to make and did not keep.
   *
   * An empty wallet is caught where it actually speaks: the booking refuses
   * with `insufficient_balance`, and that refusal is recorded against the
   * order and named to the right courier (`utils/bookingFailure`).
   */
  options.push({
    id: 'same_day',
    label: 'Same-day Delivery',
    price: sameDay.price,
    courier: 'Borzo',
    etaText: describeArrival(sameDay.arrivalBy),
    arrivalBy: sameDay.arrivalBy,
  });

  return options;
};

/**
 * Prices ONE chosen option, re-quoting rather than trusting the client.
 *
 * The browser sends back an option id, never a price. A customer who edits the
 * amount in the request must not be able to choose what they pay for delivery.
 */
const priceDeliveryOption = async (cartItems, address, isCOD, optionId) => {
  const options = await getDeliveryOptions(cartItems, address, isCOD);

  // Only options that can actually be delivered are priceable. A display-only
  // row must never become a shipping provider, whatever a request claims.
  const sellable = options.filter((o) => o.available !== false);
  const chosen = sellable.find((o) => o.id === optionId) || sellable[0];

  return {
    shippingCharges: chosen.price,
    shippingCourier: chosen.courier,
    shippingProvider: chosen.id === 'same_day' ? 'borzo' : 'shiprocket',
    freeShipping: chosen.id === 'standard' && chosen.price === 0,
    deliveryOption: chosen.id,
    arrivalBy: chosen.arrivalBy || null,
  };
};

module.exports = {
  getDeliveryOptions,
  sameDayPossible,
  freeAboveThreshold,
  basketValue,
  describeArrival,
  priceDeliveryOption,
  calculateShipping,
  isFreeShipping,
  fallbackPrice,
  FALLBACK_BANDS,
  isLocalDelivery,
  withinLocalRadius,
  LOCAL_RADIUS_KM,
  DEFAULT_ITEM_WEIGHT,
};
