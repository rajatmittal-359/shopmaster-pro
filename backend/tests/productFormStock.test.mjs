/**
 * Saving a listing must not put sold pieces back on the shelf (27 Dec 2026).
 *
 * The edit form sent the whole product back, stock included. Open it at 5,
 * sell two while it is open, correct a spelling, save - and the shop had 5
 * again, two of which no longer existed. Shopify's admin and Amazon's Manage
 * Inventory both send the quantity only when the person touched the quantity.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRequire } from 'module';
import { readFileSync } from 'fs';
import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const { stockToSend } = await import('../../web/src/lib/stockToSend.js');

describe('what the form says about stock', () => {
  it('nothing, when the seller did not touch the box', () => {
    expect(stockToSend({ editing: true, opened: 5, typed: 5 })).toBeUndefined();
    // The input turns a number into text; the same figure is still untouched.
    expect(stockToSend({ editing: true, opened: 5, typed: '5' })).toBeUndefined();
    expect(stockToSend({ editing: true, opened: null, typed: '' })).toBeUndefined();
  });

  it('the new figure, when they did - zero and empty included', () => {
    expect(stockToSend({ editing: true, opened: 5, typed: '8' })).toBe(8);
    expect(stockToSend({ editing: true, opened: 5, typed: '0' })).toBe(0);
    expect(stockToSend({ editing: true, opened: 5, typed: '' })).toBeNull();
  });

  it('always, on a new product', () => {
    expect(stockToSend({ editing: false, opened: undefined, typed: '5' })).toBe(5);
  });

  it('is what the form uses', () => {
    const form = readFileSync(new URL('../../web/src/components/seller/ProductForm.jsx', import.meta.url), 'utf8');
    expect(form).toMatch(/stock: stockToSend\(/);
  });
});

describe('and the server, told nothing, changes nothing', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps the stock the sales left', async () => {
    const Product = require('../models/Product');
    const SELLER = '6a93cf88fbb4f39f4a6d5618';
    const product = new Product({ name: 'Haar', sellerId: SELLER, price: 100, stock: 3, status: 'active' });
    vi.spyOn(product, 'save').mockResolvedValue(product);
    vi.spyOn(product, 'populate').mockResolvedValue(product);
    vi.spyOn(Product, 'findOne').mockResolvedValue(product);
    vi.spyOn(require('../utils/listingTemplate'), 'applyAttributes').mockResolvedValue({});
    vi.spyOn(require('../models/Seller'), 'findOne').mockImplementation(() => chainableQuery({}));
    const res = { status() { return this; }, json(b) { this.body = b; return this; } };
    // JSON is what travels: an undefined key is not in it.
    const body = JSON.parse(JSON.stringify({ name: 'Pink haar', stock: stockToSend({ editing: true, opened: 5, typed: 5 }) }));
    await require('../controllers/sellerController').updateProduct({ params: { productId: 'p1' }, user: { _id: SELLER, id: SELLER }, body }, res);
    expect(product.name).toBe('Pink haar');
    expect(product.stock).toBe(3);
  });
});
