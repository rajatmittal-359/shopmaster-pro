const Product = require('../models/Product');
const { withShop } = require('../utils/shopNames');
const { effectivePrice } = require('../utils/discount');

/**
 * The product feed Google fetches on a schedule.
 *
 * WHY A FEED AND NOT GOOGLE'S "SCAN MY WEBSITE"
 *   Merchant Center offers an AI scan of the site, and it says so itself: it is
 *   a ONE-TIME scan. Stock changes with every order, price changes when a sale
 *   starts, products come and go. A scan is stale the next morning - and worse,
 *   it GUESSES at price and availability. A guessed price advertised on Google
 *   while the site charges another is the exact complaint the CCPA fined
 *   FirstCry over.
 *
 *   This is generated from the same database the shop sells from, so what
 *   Google advertises and what the customer is charged cannot disagree.
 *
 * WHY IT IS PUBLIC AND UNAUTHENTICATED
 *   Google fetches it as an anonymous crawler. Everything in it is already on
 *   the public product pages - names, prices, images - so there is nothing here
 *   a visitor could not read anyway. Nothing about sellers, orders or margins
 *   goes near it.
 */

/** The site customers actually visit, which is where every link must point. */
const SITE = process.env.FRONTEND_URL || 'https://www.shopmasterpro.in';

/**
 * Representative freight, in rupees.
 *
 * India requires either shipping settings in Merchant Center or a shipping
 * attribute in the feed. This mirrors POLICY.shippingRate in the frontend's
 * config/policy.js - the same number the shipping policy page quotes, because a
 * feed that advertises one delivery charge while the page promises another is
 * a discrepancy Google checks for.
 */
const REPRESENTATIVE_SHIPPING_DEFAULT = Number(process.env.FEED_SHIPPING_RATE) || 100;
/** The admin's number (Settings → Shop) when set, else the env/default. */
const representativeShipping = async () => {
  const live = await require('../utils/liveSettings').liveSettings();
  return live && live.shop && live.shop.shippingRate > 0 ? live.shop.shippingRate : REPRESENTATIVE_SHIPPING_DEFAULT;
};

/** XML has five characters that cannot appear raw, and product names contain them. */
/**
 * Google's attribute lines from the listing template (S3, 22 Sep 2026):
 * `material` and `pattern` are filters in Shopping; `product_detail` rows
 * (section / name / value) show under "About this item". The template's
 * `feed` map says which of the category's attributes go where, so a
 * bedsheet sends its thread count and a necklace its stone.
 */
const feedAttributeLines = (p) => {
  const { TEMPLATES } = require('../config/listingTemplates');
  const t = TEMPLATES[p.templateKey] || TEMPLATES.general;
  const attrs = p.attributes || {};
  /*
   * Google takes up to THREE values on colour, material and pattern - one
   * primary and two secondary, joined by a SLASH, never a comma ("only one
   * colour will be applied" if you use commas): answer/6324487, /6324410.
   * So a multi field goes out whole rather than losing everything after the
   * first tick.
   */
  const slashed = (keys, limit = 3) => {
    // The key list is a FALLBACK chain (jewellery: base material, else
    // plating) - only the first key that has something is used. What changed
    // is what happens inside it: a multi field's own values go out together,
    // slash-joined, instead of losing everything after the first.
    const key = keys.find((k) => (Array.isArray(attrs[k]) ? attrs[k].length : attrs[k] && String(attrs[k]).trim()));
    if (!key) return '';
    const values = Array.isArray(attrs[key]) ? attrs[key] : [attrs[key]];
    return [...new Set(values.filter((v) => v && String(v).trim()).map((v) => String(v).trim()))].slice(0, limit).join('/');
  };
  const labelOf = (k) => (t.attributes.find((a) => a.key === k) || {}).label || k;
  const lines = [];
  const material = slashed(t.feed?.material || []) || p.material;
  if (material) lines.push(`<g:material>${esc(String(material).slice(0, 200))}</g:material>`);
  const pattern = slashed(t.feed?.pattern || []);
  if (pattern) lines.push(`<g:pattern>${esc(String(pattern).slice(0, 100))}</g:pattern>`);
  for (const k of t.feed?.product_detail || []) {
    const v = attrs[k];
    const value = Array.isArray(v) ? v.join(', ') : v;
    if (value && String(value).trim()) {
      lines.push(`<g:product_detail><g:section_name>${esc(t.label)}</g:section_name><g:attribute_name>${esc(labelOf(k))}</g:attribute_name><g:attribute_value>${esc(String(value).slice(0, 750))}</g:attribute_value></g:product_detail>`);
    }
  }
  return lines;
};

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** Descriptions are entered with markup; Google wants plain text. */
const plain = (html) =>
  String(html || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 5000);

const rfc3339 = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The third-party sellers' feed: same builder, the other audience. */
exports.googleSellersFeed = (req, res) => {
  req.feedAudience = 'sellers';
  return exports.googleProductFeed(req, res);
};

exports.googleProductFeed = async (req, res) => {
  try {
    const SHIPPING = await representativeShipping();
    /*
     * WHOSE products go to Google - one feed per sub-account (23 Sep 2026).
     *
     *   Google's marketplace rules (support.google.com/merchants/answer/14228975):
     *   a sub-account may hold only ONE seller's offers, except the
     *   multi-seller type, which holds many and requires `external_seller_id`
     *   on every item. The structure Google recommends for a marketplace that
     *   also sells its own goods is exactly ours:
     *
     *     marketplace-owned (1P)  →  the house shop, one per MCA
     *     multi-seller            →  every third-party seller together
     *
     *   So this controller serves TWO feeds from one query, and the Merchant
     *   Center holds one data source per sub-account:
     *
     *     /api/feed/google.xml          → the house shop only      (1P account)
     *     /api/feed/google-sellers.xml  → every other seller       (multi-seller account)
     *
     *   Mixing them - which the old FEED_ALL_SELLERS flag would have done -
     *   puts another seller's goods inside the 1P account, and that is the
     *   misrepresentation suspension. The flag is gone; `audience` decides.
     */
    const audience = req.feedAudience === 'sellers' ? 'sellers' : 'own';
    const filter = { isActive: true, isDeleted: { $ne: true } };

    {
      const Seller = require('../models/Seller');
      const own = await Seller.find({ isPlatformOwned: true }).select('userId').lean();
      const ids = own.map((s) => s.userId);
      /*
       * Suspended shops and shops on a break stay out of BOTH feeds
       * (27 Dec 2026). Splitting the feed in two replaced `filter.sellerId`
       * whole and took the hidden-shop filter with it, so Google went on
       * advertising goods whose page said "not found". The two lists are
       * joined here because each audience needs them joined differently.
       */
      const hidden = await require('../utils/hiddenSellers').hiddenSellerIds();
      const isHidden = new Set(hidden.map(String));
      filter.sellerId = audience === 'sellers' ? { $nin: [...ids, ...hidden] } : { $in: ids.filter((id) => !isHidden.has(String(id))) };
    }

    const products = await withShop(
      await Product.find(filter)
        .populate({ path: 'category', select: 'name googleProductCategory parentCategory', populate: { path: 'parentCategory', select: 'name googleProductCategory' } })
        .populate('sellerId', 'name')
        .sort({ updatedAt: -1 })
        .limit(5000)
        .lean()
    );

    const items = products
      /*
       * image_link is required, and a product without one is rejected. Sending
       * it anyway earns a feed full of errors that buries the real problems.
       */
      .filter((p) => p.images?.length && p.name && p.price > 0)
      .map((p) => {
        const { price, onSale, was } = effectivePrice(p);
        const link = `${SITE}/products/${p.slug || p._id}`;

        const parts = [
          `<g:id>${esc(p._id)}</g:id>`,
          `<title>${esc(p.name.slice(0, 150))}</title>`,
          `<description>${esc(plain(p.description) || p.name)}</description>`,
          `<link>${esc(link)}</link>`,
          `<g:image_link>${esc(p.images[0])}</g:image_link>`,
        ];

        // Up to ten extra pictures; Google ignores the rest anyway.
        p.images.slice(1, 11).forEach((img) => {
          parts.push(`<g:additional_image_link>${esc(img)}</g:additional_image_link>`);
        });

        parts.push(
          `<g:availability>${p.stock > 0 ? 'in_stock' : 'out_of_stock'}</g:availability>`,
          `<g:condition>new</g:condition>`
        );

        /*
         * price is the REGULAR price and sale_price is what is being charged.
         * Sending only the sale price would advertise it as the normal price
         * and lose the strikethrough Google shows - and would mean the feed
         * disagreed with the page, which shows both.
         */
        if (onSale && was) {
          parts.push(`<g:price>${was.toFixed(2)} INR</g:price>`);
          parts.push(`<g:sale_price>${price.toFixed(2)} INR</g:sale_price>`);

          if (p.saleEndsAt) {
            const from = p.saleStartsAt || new Date();
            parts.push(
              `<g:sale_price_effective_date>${rfc3339(from)}/${rfc3339(p.saleEndsAt)}</g:sale_price_effective_date>`
            );
          }
        } else {
          parts.push(`<g:price>${price.toFixed(2)} INR</g:price>`);
        }

        /*
         * Google REQUIRES colour, gender and age group for free listings in
         * category 166, "Apparel & Accessories" - which is where every piece of
         * jewellery sits. All three were missing, and 17 products sat in
         * "Under review" while they were.
         *
         * Emitted only when the product actually carries them. A product with
         * no colour recorded is flagged by Merchant Center as missing one
         * attribute, which is visible and fixable; inventing a colour here
         * would be a guess nobody could see, and Google disapproves a wrong
         * attribute exactly as it does a missing one.
         *
         * `size` is deliberately absent: Google asks for it only on Clothing
         * (1604) and Shoes (187).
         */
        if (p.color) parts.push(`<g:color>${esc(p.color)}</g:color>`);
        parts.push(...feedAttributeLines(p));
        if (p.gender) parts.push(`<g:gender>${esc(p.gender)}</g:gender>`);
        if (p.ageGroup) parts.push(`<g:age_group>${esc(p.ageGroup)}</g:age_group>`);

        /*
         * Size, and the thread that ties one style's sizes together.
         *
         * Google REQUIRES size for Clothing (1604) and Shoes (187) - without it
         * those products are disapproved for free listings, which is why this
         * exists at all. It is skipped for jewellery, where Google does not ask
         * and an invented "Free Size" would be noise.
         *
         * `item_group_id` is what turns three separate feed items into one
         * product with three sizes in Google's eyes. Sent only when the seller
         * has actually grouped them, because a group of one is not a group.
         */
        if (p.size) parts.push(`<g:size>${esc(p.size)}</g:size>`);
        if (p.variantGroupId) {
          parts.push(`<g:item_group_id>${esc(p.variantGroupId)}</g:item_group_id>`);
        }

        // The brand Google shows is the SHOP, never the owner's name (utils/shopNames).
        const brand = p.brand || p.shop?.name;
        if (brand) parts.push(`<g:brand>${esc(brand)}</g:brand>`);
        /*
         * Marketplace feeds (21 Sep 2026, Google's "About marketplaces"): a
         * multi-seller account REQUIRES external_seller_id on every item, or
         * the item is disapproved; seller_name is what shoppers see. Sent only
         * when the feed carries more than the house shop - the current
         * standard account may hold one seller's offers, and Google's rule is
         * that a marketplace converts to a Marketplace MCA first (OPS).
         */
        /*
         * Multi-seller accounts REQUIRE external_seller_id on every item or
         * the item is disapproved; the same page says the seller NAME is not
         * displayed for this account type, so it is not sent. The 1P feed
         * carries neither - there is only one seller in that account.
         */
        if (audience === 'sellers' && p.shop?.id) {
          parts.push(`<g:external_seller_id>${esc(p.shop.id)}</g:external_seller_id>`);
        }
        if (p.sku) parts.push(`<g:mpn>${esc(p.sku)}</g:mpn>`);

        /*
         * Handmade and own-label jewellery has no barcode. Google's own
         * instruction for that case is identifier_exists: no - guessing at a
         * GTIN, or leaving the field out, gets the product disapproved.
         */
        if (!p.sku) parts.push(`<g:identifier_exists>no</g:identifier_exists>`);

        if (p.category?.name) {
          // Our own path (parent > leaf) as product_type, and Google's name
          // for the branch as google_product_category - the leaf's, else the
          // parent's. Google classifies and approves by the second.
          const parent = p.category.parentCategory;
          const path = parent?.name ? `${parent.name} > ${p.category.name}` : p.category.name;
          parts.push(`<g:product_type>${esc(path)}</g:product_type>`);
          const gpc = p.category.googleProductCategory || parent?.googleProductCategory;
          if (gpc) parts.push(`<g:google_product_category>${esc(gpc)}</g:google_product_category>`);
        }

        /*
         * India requires shipping in the feed or settings in the account.
         * A product the seller delivers free says zero, which is the same thing
         * the product page says.
         */
        parts.push(
          `<g:shipping><g:country>IN</g:country><g:price>${
            p.freeShipping ? '0.00' : SHIPPING.toFixed(2)
          } INR</g:price></g:shipping>`
        );

        return `    <item>\n      ${parts.join('\n      ')}\n    </item>`;
      });

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>${esc(process.env.BUSINESS_NAME || 'ShopMaster Pro')}</title>
    <link>${esc(SITE)}</link>
    <description>Artificial jewellery from Jaipur.</description>
${items.join('\n')}
  </channel>
</rss>`;

    res.set('Content-Type', 'application/xml; charset=utf-8');
    // Google fetches this once a day; an hour of caching spares the database
    // without ever serving a price that is a day old.
    res.set('Cache-Control', 'public, max-age=3600');
    return res.send(xml);
  } catch (error) {
    console.error('PRODUCT FEED ERROR:', error.message);
    return res.status(500).send('<?xml version="1.0"?><error>Feed unavailable</error>');
  }
};

/**
 * /api/feed/promotions.txt - live coupons for Merchant Center's promotions
 * add-on (utils/promotionsFeed). Same seller scope as the product feed: a
 * seller-funded coupon is listed only if that seller's products are fed.
 */
exports.googlePromotionsFeed = async (req, res) => {
  try {
    const Coupon = require('../models/Coupon');
    const Seller = require('../models/Seller');
    const { eligible, tsv } = require('../utils/promotionsFeed');
    /*
     * The promotions add-on lives on the 1P sub-account, so this file carries
     * the house shop's coupons only. A third-party seller's coupon would have
     * to be submitted in that seller's own sub-account (23 Sep 2026).
     */
    const own = await Seller.find({ isPlatformOwned: true }).select('userId').lean();
    const sellerIds = new Set(own.map((s) => String(s.userId)));
    const coupons = await Coupon.find({ isActive: true }).lean();
    const body = tsv(eligible(coupons, { sellerIds }));
    res.set('Content-Type', 'text/tab-separated-values; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=3600');
    return res.send(body);
  } catch (error) {
    console.error('PROMOTIONS FEED ERROR:', error.message);
    return res.status(500).send('promotions feed unavailable');
  }
};

module.exports.feedAttributeLines = feedAttributeLines;
