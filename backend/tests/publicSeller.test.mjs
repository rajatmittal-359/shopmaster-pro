/**
 * What a shopper may see about a seller, and what they may not.
 *
 * WHY THIS PAGE EXISTS
 *   On a marketplace the shopper is buying from somebody they have never heard
 *   of. Etsy and eBay both make the seller a place with a rating and a history;
 *   we printed a name on a product and nothing else.
 *
 * WHAT THESE TESTS DEFEND
 *   1. Nothing private leaks. The commission rate, payout details, GSTIN,
 *      phone, pickup address and whether the platform owns the shop are all on
 *      the same document, and a `.lean()` of the whole thing would have handed
 *      over every one of them.
 *   2. A shop that is unapproved or suspended is a 404, not an empty profile -
 *      a suspended seller's products are already hidden, and their page must
 *      go with them.
 *   3. The shop rating is WEIGHTED by review count. A plain average of
 *      averages lets one five-star review outrank fifty reviews at 4.2.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import express from 'express';
import request from 'supertest';

const require = createRequire(import.meta.url);

const Seller = require('../models/Seller');
const Product = require('../models/Product');
const Category = require('../models/Category');
const publicSellerRoutes = require('../routes/publicSellerRoutes');

const app = express();
app.use('/api/public/sellers', publicSellerRoutes);

const USER_ID = '6a93cf88fbb4f39f4a6d5618';

/** Everything the Seller document actually holds, private parts included. */
const FULL_SELLER = {
  userId: USER_ID,
  businessName: 'Meera Jewels',
  isApproved: true,
  status: 'active',
  createdAt: new Date('2025-12-21'),
  commissionRate: 0,
  isPlatformOwned: true,
  gstNumber: 'GSTIN1234567',
  bankDetails: { accountNumber: '000123456789', ifscCode: 'HDFC0000001' },
  pickupAddress: { phone: '9876500001', address1: '12, Test Lane' },
};

const originals = {};

const seed = ({ seller = FULL_SELLER, products = [], rating = [] } = {}) => {
  Seller.findOne = vi.fn(() => ({
    select: () => ({ lean: async () => (seller ? { ...seller } : null) }),
  }));
  const from = (n) => ({ skip: from, limit: (max) => ({ lean: async () => products.slice(n, n + max) }) });
  Product.find = vi.fn(() => ({
    select: () => ({ sort: () => from(0) }),
  }));
  Product.countDocuments = vi.fn(async () => products.length);
  Product.aggregate = vi.fn(async () => rating);
  Category.getBrowsableIds = vi.fn(async () => ['c1']);
};

beforeEach(() => {
  originals.sellerFindOne = Seller.findOne;
  originals.productFind = Product.find;
  originals.count = Product.countDocuments;
  originals.aggregate = Product.aggregate;
  originals.browsable = Category.getBrowsableIds;
  seed();
});

afterEach(() => {
  Seller.findOne = originals.sellerFindOne;
  Product.find = originals.productFind;
  Product.countDocuments = originals.count;
  Product.aggregate = originals.aggregate;
  Category.getBrowsableIds = originals.browsable;
});

describe('every product can be reached from the shop page', () => {
  /*
   * The page said "33 products" and showed 24, with no way to the other nine
   * (27 Dec 2026).
   */
  const shelf = Array.from({ length: 33 }, (_, i) => ({ _id: `p${i + 1}`, name: `Piece ${i + 1}` }));
  const ids = async (query = '') => {
    const res = await request(app).get(`/api/public/sellers/${USER_ID}${query}`);
    expect(res.status).toBe(200);
    return { ids: res.body.products.map((p) => p._id), ...res.body };
  };

  it('gives the rest on page 2, and says how many pages there are', async () => {
    seed({ products: shelf });
    const one = await ids();
    const two = await ids('?page=2');
    expect(one.ids).toHaveLength(24);
    expect(one).toMatchObject({ totalPages: 2, currentPage: 1 });
    expect(two).toMatchObject({ totalPages: 2, currentPage: 2 });
    expect([...one.ids, ...two.ids]).toEqual(shelf.map((p) => p._id));
  });

  it('a page number that is not one is page 1', async () => {
    seed({ products: shelf });
    for (const bad of ['0', '-3', '2.5', 'abc', '1e999']) expect((await ids(`?page=${bad}`)).currentPage).toBe(1);
  });

  it('the page draws the pager, and the pager stays in this shop', async () => {
    const { readFileSync } = await import('fs');
    const read = (f) => readFileSync(new URL(`../../web/src/${f}`, import.meta.url), 'utf8');
    expect(read('components/shop/ShopView.jsx')).toMatch(/<Pagination /);
    for (const f of ['app/[shop]/page.js', 'app/sellers/[id]/page.js']) expect(read(f)).toMatch(/searchParams/);
    const { shopPageHref } = await import('../../web/src/lib/shopSchema.js');
    expect(shopPageHref({ id: 'u1', slug: 'meera' }, 2)).toBe('/meera?page=2');
    expect(shopPageHref({ id: 'u1', slug: 'meera' }, 1)).toBe('/meera');
    expect(shopPageHref({ id: 'u1' }, 3)).toBe('/sellers/u1?page=3');
  });
});

describe('what a shopper is told', () => {
  it('gives the shop name, when it started, and how much it sells', async () => {
    seed({ products: [{ _id: 'p1', name: 'A ring' }] });

    const res = await request(app).get(`/api/public/sellers/${USER_ID}`);

    expect(res.status).toBe(200);
    expect(res.body.seller.businessName).toBe('Meera Jewels');
    expect(res.body.seller.sellingSince).toBeTruthy();
    expect(res.body.seller.productCount).toBe(1);
  });

  it('weights the shop rating by how many reviews each product has', async () => {
    // 4.2 x 50 reviews and 5.0 x 1 = 4.2 to one decimal, not 4.6.
    seed({ rating: [{ weighted: 4.2 * 50 + 5 * 1, reviews: 51 }] });

    const res = await request(app).get(`/api/public/sellers/${USER_ID}`);

    expect(res.body.seller.rating.average).toBe(4.2);
    expect(res.body.seller.rating.reviews).toBe(51);
  });

  it('says nothing rather than zero when nobody has reviewed yet', async () => {
    // A shop showing "0.0 stars" reads as bad, not as new.
    seed({ rating: [] });

    const res = await request(app).get(`/api/public/sellers/${USER_ID}`);

    expect(res.body.seller.rating).toBeNull();
  });
});

describe('what never leaves the server', () => {
  it('leaks no commission, bank details, PAN, phone or pickup address', async () => {
    const res = await request(app).get(`/api/public/sellers/${USER_ID}`);
    const body = JSON.stringify(res.body);

    for (const secret of [
      'commissionRate',
      'bankDetails',
      '000123456789',
      'HDFC0000001',
      '"pan"',
      '9876500001',
      'isPlatformOwned',
    ]) {
      expect(body).not.toContain(secret);
    }
  });

  /*
   * The GSTIN is the one identifier that IS public (plan 2.40, 15 Sep 2026):
   * the Consumer Protection (E-Commerce) Rules 2020 ask a marketplace to
   * show each seller's legal name and GSTIN, Amazon and Flipkart print it on
   * the seller profile, and it is on every invoice. Only under `legal`,
   * never the PAN on its own.
   */
  /*
   * The business address joined the line on 15 Sep 2026: rule 6(5)(a)-(b) of
   * the E-Commerce Rules 2020 makes the marketplace show each seller's
   * geographic address, and Amazon prints it on the seller profile. The phone
   * stays private - orders and complaints go through the platform.
   */
  it('shows the seller-of-record line: legal name, address and GSTIN - never the phone or PAN', async () => {
    const res = await request(app).get(`/api/public/sellers/${USER_ID}`);
    expect(res.body.seller.legal).toEqual({
      name: 'Meera Jewels',
      address: '12, Test Lane',
      gstin: 'GSTIN1234567',
      enrolled: '',
      postal: { street: '12, Test Lane', locality: '', region: '', postalCode: '' },
    });
  });

  /*
   * `postal` carries the same four parts as `address`, apart, for the shop
   * page's schema.org PostalAddress (29 Sep 2026). The test that matters is
   * that it stays the SAME address: the moment the two disagree, the website
   * and the Google Business Profile stop matching, and the entity match is
   * the whole reason the field exists.
   */
  it('sends the address unjoined as well, and the two say the same thing', async () => {
    seed({
      seller: {
        ...FULL_SELLER,
        pickupAddress: { phone: '9876500001', address1: 'C-13, Hari Marg', city: 'Jaipur', state: 'Rajasthan', pincode: '302019' },
      },
    });

    const { legal } = (await request(app).get(`/api/public/sellers/${USER_ID}`)).body.seller;

    expect(legal.postal).toEqual({ street: 'C-13, Hari Marg', locality: 'Jaipur', region: 'Rajasthan', postalCode: '302019' });
    expect(legal.address).toBe('C-13, Hari Marg, Jaipur Rajasthan 302019');
    for (const part of Object.values(legal.postal)) expect(legal.address).toContain(part);
  });

  it('never sends the pickup phone, even inside postal', async () => {
    const { legal } = (await request(app).get(`/api/public/sellers/${USER_ID}`)).body.seller;
    expect(JSON.stringify(legal)).not.toContain('9876500001');
  });
});

describe('shops that are not open', () => {
  it('answers 404 for a seller who was never approved', async () => {
    seed({ seller: { ...FULL_SELLER, isApproved: false } });

    const res = await request(app).get(`/api/public/sellers/${USER_ID}`);
    expect(res.status).toBe(404);
  });

  it('answers 404 for a suspended shop, whose products are hidden anyway', async () => {
    seed({ seller: { ...FULL_SELLER, status: 'suspended' } });

    const res = await request(app).get(`/api/public/sellers/${USER_ID}`);
    expect(res.status).toBe(404);
  });

  it('answers 404 when there is no such seller', async () => {
    seed({ seller: null });

    const res = await request(app).get(`/api/public/sellers/${USER_ID}`);
    expect(res.status).toBe(404);
  });
});

/**
 * THE FIELDS THE CARD NEEDS (30 Sep 2026)
 *
 *   The shop page draws every product with the SAME `ProductCard` the rest of
 *   the site uses, and on 22 Sep that card grew "Add to cart" and "Buy now"
 *   under it. From that day the card decides what to draw from
 *   `stock - reserved`; a product arriving without those two fields reads as
 *   0 and the card says "Out of stock" with no buttons.
 *
 *   This route's select was written on 9 Sep, when the card was a plain tile
 *   that needed neither. Nothing threw - a missing field is `undefined`, and
 *   `undefined || 0` is 0 - and "Out of stock" is a plausible enough thing to
 *   read that nobody looking at the page saw a bug. Every product on every
 *   shop page was unbuyable for eight days.
 *
 *   Asserting the RESPONSE would not have caught it: the mocks here ignore
 *   what `.select()` is handed. So the contract itself is the test - this
 *   route must ask the database for what the card reads.
 */
describe('the fields the product card needs', () => {
  const selectFor = async () => {
    let asked = '';
    Product.find = vi.fn(() => ({
      select: (fields) => {
        asked = fields;
        return { sort: () => ({ skip: () => ({ limit: () => ({ lean: async () => [] }) }) }) };
      },
    }));
    await request(app).get(`/api/public/sellers/${USER_ID}`);
    return asked;
  };

  it('asks for stock and reserved, which decide the buy buttons', async () => {
    const asked = await selectFor();

    expect(asked.split(/\s+/)).toEqual(expect.arrayContaining(['stock', 'reserved']));
  });

  it('sends the answer too, so no component has to subtract for itself', async () => {
    // utils/availability owns this. Five components each doing their own
    // `stock - reserved` is how the shop page came to lie about its stock.
    seed({ products: [{ _id: 'p1', name: 'A ring', stock: 5, reserved: 2, lowStockThreshold: 3 }] });

    const res = await request(app).get(`/api/public/sellers/${USER_ID}`);

    expect(res.body.products[0].availability).toEqual({ available: 3, state: 'low', inStock: true });
  });
});
