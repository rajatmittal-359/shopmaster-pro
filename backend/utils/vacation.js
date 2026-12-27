/**
 * A shop on a break (19 Sep 2026) - Etsy's Vacation Mode, Seller Central's
 * Holiday settings, sized for us.
 *
 * WHY
 *   The house shop closes for Diwali; every small seller closes for
 *   something. Without a switch the seller either turns forty products off
 *   one by one (and forgets to turn them back on) or leaves them on and
 *   collects late-dispatch penalties for orders nobody could pack. The
 *   marketplaces solved this with one switch and a return date.
 *
 * WHAT IT DOES (Etsy's shape)
 *   - the shop's products leave the lists, search, suggest, the feed and the
 *     sitemap, like a suspended seller's - but the product page and the shop
 *     page stay reachable, saying "back on <date>", with buying disabled;
 *   - checkout refuses a line from a shop on a break, in words;
 *   - the switch expires by itself on the date, so nobody has to remember.
 *   Orders already placed are untouched: the dispatch clock keeps running on
 *   them, which is why the seller panel says so before the switch goes on.
 *
 * Stored on the Seller as `vacation: { on, until, note }`; read here only.
 */
const DAY = 86400 * 1000;
const MAX_DAYS = 60;

/** True while the switch is on and the date (if any) has not passed. */
const onBreak = (seller, now = new Date()) => {
  const v = seller?.vacation;
  if (!v?.on) return false;
  if (v.until && new Date(v.until).getTime() + DAY <= now.getTime()) return false; // the "until" day itself still counts
  return true;
};

const untilText = (until) => (until ? new Date(until).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : null);

/** What the storefront prints: null when open, else { until, untilText, note }. */
const breakOf = (seller, now = new Date()) => {
  if (!onBreak(seller, now)) return null;
  const v = seller.vacation;
  return { until: v.until || null, untilText: untilText(v.until), note: v.note || '' };
};

/** Validate what the seller typed; returns { value } or { error }. */
const cleanVacation = (body = {}, now = new Date()) => {
  const on = Boolean(body.on);
  const note = String(body.note || '').replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 140).trim();
  let until = null;
  if (body.until) {
    until = new Date(body.until);
    if (Number.isNaN(until.getTime())) return { error: 'The return date is not a date' };
    if (on && until.getTime() < now.getTime() - DAY) return { error: 'The return date has already passed' };
    if (on && until.getTime() > now.getTime() + MAX_DAYS * DAY) return { error: `A break can be up to ${MAX_DAYS} days; set a nearer date and extend it later` };
  }
  return { value: { on, until, note } };
};

/**
 * Closed by us: suspended, or turned down. Its products leave the lists by
 * themselves (utils/hiddenSellers), but a basket filled before that still held
 * them, and checkout took the order (27 Dec 2026).
 */
const isClosed = (seller) => seller?.status === 'suspended' || seller?.kycStatus === 'rejected';

/**
 * Checkout's question: can any of these sellers not take an order right now? Returns
 * null, or { sellerId, businessName, message } for the first one - the words
 * the customer reads.
 */
const firstOnBreak = async (sellerIds, now = new Date()) => {
  const ids = [...new Set((sellerIds || []).filter(Boolean).map(String))];
  if (!ids.length) return null;
  const Seller = require('../models/Seller');
  const rows = await Seller.find({ userId: { $in: ids }, $or: [{ 'vacation.on': true }, { status: 'suspended' }, { kycStatus: 'rejected' }] }).select('userId businessName vacation status kycStatus').lean();
  // The reason stays between us and the shop.
  const closed = rows.find(isClosed);
  if (closed) return { sellerId: String(closed.userId), businessName: closed.businessName, message: `${closed.businessName} is not taking orders right now. Remove its items to place the rest of the order.` };
  const hit = rows.find((r) => onBreak(r, now));
  if (!hit) return null;
  const back = untilText(hit.vacation.until);
  return { sellerId: String(hit.userId), businessName: hit.businessName, message: `${hit.businessName} is on a break${back ? ` until ${back}` : ''}. Remove its items to place the rest of the order, or come back then.` };
};

/** The Mongo filter for sellers currently on a break (for hiddenSellers). */
const activeFilter = (now = new Date()) => ({ 'vacation.on': true, $or: [{ 'vacation.until': null }, { 'vacation.until': { $gte: new Date(now.getTime() - DAY) } }] });

module.exports = { isClosed, onBreak, breakOf, cleanVacation, activeFilter, firstOnBreak, untilText, MAX_DAYS };
