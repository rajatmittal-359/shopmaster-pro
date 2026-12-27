/**
 * Talking to the API from the server.
 *
 * WHY EVERY CALL IS HERE AND NOT IN THE PAGES
 *   Each one carries a cache lifetime, and that lifetime is a decision about
 *   how stale a price may be. Scattered through the pages those decisions get
 *   copied without their reasons; here they are visible next to each other.
 *
 * WHY IT NEVER THROWS AT THE PAGE
 *   A page that throws on a 404 renders an error where a "not found" belongs.
 *   These return null instead, and the page decides - which for a product means
 *   calling notFound() BEFORE it returns any JSX, so Next can still send a real
 *   404 status rather than a soft one.
 */
const CONFIGURED_API = process.env.NEXT_PUBLIC_API_URL || 'https://shopmaster-api-sg.onrender.com/api';

/*
 * In the browser the API is always /api on the page's own origin - Next
 * proxies it to the API service (next.config.mjs rewrites). That is what
 * makes the session cookies first-party (19 Sep 2026): the API sets them,
 * the browser keeps them for this site, no script can read them. It also
 * means a phone on the same Wi-Fi works without knowing the API's port.
 * On the server (pages rendering) the configured URL is called directly.
 */
const resolveApi = () => {
  // On the server: an internal address when one is given (in Docker the API
  // is `http://api:5000/api` on the compose network - no trip through the
  // public internet and Caddy for every server-rendered page), else the
  // public one. API_INTERNAL_URL is read at runtime, never inlined.
  if (typeof window === 'undefined') return process.env.API_INTERNAL_URL || CONFIGURED_API;
  return `${window.location.origin}/api`;
};
const API = resolveApi();

/**
 * Five minutes.
 *
 * The catalogue is read on every page load and changes rarely, so this removes
 * a round trip to Singapore from most visits. It is also the outer limit of how
 * wrong a price may be on screen - and the server, not the page, decides what
 * is actually charged, so a stale figure cannot become a wrong charge.
 */
const CATALOGUE_TTL = 300;

/**
 * A CLOSED PAGE HAS TO CLOSE (27 Dec 2026).
 *
 *   `revalidate` alone does not make five minutes the outer limit. Next hands
 *   over the old copy, asks the API behind it, and stores the new answer ONLY
 *   when it is a 200 (next/dist/server/lib/patch-fetch). So once a product was
 *   hidden or its shop suspended, the 404 was thrown away on every visit and
 *   the last good copy was served for ever - "InStock", to shoppers and to
 *   Google, for something nobody could buy. The same rule showed a page nobody
 *   had opened since yesterday at yesterday's price.
 *
 *   Two locks. The API drops the `catalogue` tag the moment something closes
 *   (backend utils/webRevalidate). And if that call is lost, a copy past its
 *   lifetime plus a minute is not believed: the API is asked directly, and a
 *   404 is taken as the answer. The minute is so a page that is visited all
 *   day keeps being refreshed in the background and never waits.
 *
 *   When the API does not answer, the old copy still stands - a restart must
 *   not turn the whole shop into "not found".
 */
const GRACE = 60;
const CATALOGUE = { tags: ['catalogue'], refuseOld: true };

const tooOld = (res, lifetime) => {
  const made = Date.parse(res.headers.get('date') || '');
  return Number.isFinite(made) && Date.now() - made > (lifetime + GRACE) * 1000;
};

const get = async (path, { revalidate = CATALOGUE_TTL, tags, refuseOld = false } = {}) => {
  try {
    /*
     * A timeout here too (28 Sep 2026). `authedFetch` got one when a save
     * hung with the button stuck on "Saving…", but the product form's FIRST
     * call is this one - the category tree - and a hang here leaves the whole
     * page on "Loading…" for ever with no way back. Fifteen seconds is
     * generous for a cached catalogue read.
     */
    let res = await fetch(`${API}${path}`, { next: { revalidate, ...(tags ? { tags } : {}) }, signal: AbortSignal.timeout(15_000) });
    if (refuseOld && tooOld(res, revalidate)) {
      const now = await fetch(`${API}${path}`, { cache: 'no-store', signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (now && (now.ok || now.status === 404)) res = now;
    }
    /*
     * 404 is an ANSWER, not a failure: the API sends it for a category slug
     * that does not exist. Collapsing it into null would make the page show
     * "could not load" for something that simply is not there - and a listing
     * that answers 200 with an empty grid is a soft 404 Google indexes.
     */
    if (res.status === 404) return { __notFound: true };
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    // A page half-rendered with a missing block beats a 500. The caller decides
    // what to show; this only refuses to crash the render.
    console.error(`API ${path} failed:`, err.message);
    return null;
  }
};

/** One product, by slug or by the old ObjectId - the API accepts both. */
export const getProduct = async (slug) => {
  const data = await get(`/public/products/${encodeURIComponent(slug)}`, CATALOGUE);
  if (!data?.product) return null; // __notFound has no .product either

  /*
   * The sibling sizes travel with the product because the page needs them in
   * the same render - fetching them separately would mean the size picker
   * appearing a moment after the price, which is exactly the sort of shift
   * that gets counted against the page.
   */
  return { ...data.product, variants: data.variants || [] };
};

/** The reviews shown on a product page. */
export const getReviews = async (productId) => {
  // Not cached: the person who just posted a review is the next person to
  // load this page, and a list that shows their review a minute later reads
  // as lost. Reviews are cheap to fetch and rare to change.
  const data = await get(`/reviews/product/${productId}`, { revalidate: 0 });
  // The endpoint has been through two shapes; accept both rather than break.
  return data?.reviews || (Array.isArray(data) ? data : []);
};

/**
 * More from the same category, minus this one.
 *
 * Asks for one extra and drops the current product client-side: filtering by id
 * in the query would need an endpoint change, and this costs one row.
 */
/**
 * "Aapko ye bhi pasand aayega" (plan 2.21): the products whose vectors sit
 * nearest this one - jewellery next to jewellery, a bridal set next to a
 * bridal set - falling back to the category when the vectors cannot answer.
 * Cached like the catalogue; a product's neighbours change when the
 * catalogue does, not per visitor.
 */
export const getSimilar = async (productIdOrSlug, limit = 8) => {
  const data = await get(`/public/products/${encodeURIComponent(productIdOrSlug)}/similar`, CATALOGUE);
  return (data?.products || []).slice(0, limit);
};

/** The newest good reviews across the shop (home "What customers say", S4). */
export const getRecentReviews = async (limit = 6, min = 4) => {
  const data = await get(`/reviews/recent?limit=${limit}&min=${min}`, { revalidate: 300 });
  return data?.reviews || [];
};

export const getRelated = async (categorySlug, excludeId, limit = 4) => {
  if (!categorySlug) return [];
  const data = await get(
    `/public/products?category=${encodeURIComponent(categorySlug)}&limit=${limit + 1}`,
    CATALOGUE
  );
  return (data?.products || []).filter((p) => p._id !== excludeId).slice(0, limit);
};

/**
 * The listing. `params` is whatever the URL carried, minus anything empty -
 * an empty `?color=` in the query string would otherwise be sent to the API as
 * a filter for products whose colour is the empty string.
 */
export const getProducts = async (params = {}) => {
  const qs = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
  ).toString();
  const data = await get(`/public/products?${qs}`, CATALOGUE);
  if (data?.__notFound) return { notFound: true };
  return data;
};

/** The colours and price range that genuinely exist inside the current view. */
export const getFilters = async (params = {}) => {
  const qs = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
  ).toString();
  return (await get(`/public/products/filters?${qs}`)) || { colors: [], price: null };
};

/**
 * The category tree, with a live product count on every node.
 *
 * Cached for an hour rather than five minutes: categories are created by hand
 * a few times a year, and this is fetched on every listing page.
 */
export const getCategories = async () => {
  const data = await get('/public/products/categories/tree', { revalidate: 3600 });
  return data?.categories || data?.tree || [];
};

/**
 * A seller's public page.
 *
 * Cached like the catalogue: it is the same answer for everybody, and a shop's
 * name and rating do not change by the minute.
 */
export const getSeller = async (userId, page = 1) => {
  const data = await get(`/public/sellers/${encodeURIComponent(userId)}${page > 1 ? `?page=${page}` : ''}`, CATALOGUE);
  if (!data || data.__notFound) return null;
  return data;
};

export const apiBase = API;

/** The seller rulebook - the numbers the backend enforces (config/sellerRules.js). */
export const getSellerRules = async () => {
  try {
    return await get('/public/seller-rules', { revalidate: 300 });
  } catch {
    return null;
  }
};

/** Every coupon a shopper can use right now (public; codes are meant to be seen). */
export const getCoupons = async () => {
  try {
    const data = await get('/public/coupons', { revalidate: 300 });
    return data?.coupons || [];
  } catch {
    return [];
  }
};

/**
 * The platform's settings as the storefront reads them (public subset). Null
 * when the API is down - callers fall back to the code's defaults in
 * config/policy.js.
 *
 * Tagged `settings` so an admin save shows at once: the API asks the web
 * server to drop the tag (app/_revalidate, 2.56) the moment Settings are
 * saved. The 30-second floor is for when that call is not configured - Rajat
 * cleared the home copy on launch night and watched the old words sit there
 * for the five minutes this used to cache.
 */
export const getSettings = async () => {
  try {
    return await get('/public/settings', { revalidate: 30, tags: ['settings'] });
  } catch {
    return null;
  }
};
