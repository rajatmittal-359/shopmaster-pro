/**
 * A page that has closed must close (27 Dec 2026).
 *
 * The web server keeps the API's answers for five minutes, and Next stores
 * only a 200: the 404 that comes after a shop is suspended or a product is
 * hidden never replaced the stored copy, so the old page was served for ever
 * as "InStock". Two locks are tested here - the API tells the web server the
 * moment something closes, and the web server refuses its own old copy even
 * when that call is lost.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';

import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const { getProduct, getProducts, getSeller } = await import('../../web/src/lib/api.js');

const answer = (status, body, ageSeconds = 0) =>
  new Response(JSON.stringify(body), { status, headers: { date: new Date(Date.now() - ageSeconds * 1000).toUTCString() } });

describe('the web server never trusts a copy older than its lifetime', () => {
  let live;
  let stored;
  beforeEach(() => {
    // Next's rule: a stale copy is handed over as it is; only `no-store` reaches the API.
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => (init?.cache === 'no-store' ? live() : stored())));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a product hidden an hour ago is gone, though the stored copy still says 200', async () => {
    stored = () => answer(200, { product: { _id: 'p1', name: 'Haar' } }, 3600);
    live = () => answer(404, { message: 'Product not found' });
    expect(await getProduct('haar')).toBeNull();
  });

  it('a suspended shop and a closed category go the same way', async () => {
    stored = () => answer(200, { seller: { id: 's1' }, products: [] }, 3600);
    live = () => answer(404, { message: 'No such shop' });
    expect(await getSeller('s1')).toBeNull();
    expect(await getProducts({ category: 'rings' })).toEqual({ notFound: true });
  });

  it('a copy inside its lifetime is used as it is - no second call', async () => {
    stored = () => answer(200, { product: { _id: 'p1', name: 'Haar' } }, 120);
    live = () => { throw new Error('must not be asked'); };
    expect((await getProduct('haar')).name).toBe('Haar');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('when the API is down the old copy still stands - a restart must not 404 the shop', async () => {
    stored = () => answer(200, { product: { _id: 'p1', name: 'Haar' } }, 3600);
    live = () => { throw new Error('ECONNREFUSED'); };
    expect((await getProduct('haar')).name).toBe('Haar');
    live = () => answer(503, {});
    expect((await getProduct('haar')).name).toBe('Haar');
  });

  it('the three reads carry the tag the API drops', async () => {
    stored = () => answer(200, { product: {}, seller: {}, products: [] });
    await getProduct('haar');
    await getSeller('s1');
    await getProducts({});
    for (const [, init] of fetch.mock.calls) expect(init.next.tags).toContain('catalogue');
  });
});

describe('the API tells the web server at once', () => {
  const Product = require('../models/Product');
  const SELLER = '6a93cf88fbb4f39f4a6d5618';
  const res = () => ({ code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const tagsSent = () => fetch.mock.calls.map(([url, init]) => [String(url), JSON.parse(init.body).tag]);
  let product;

  beforeEach(() => {
    process.env.WEB_REVALIDATE_TOKEN = 'test-token';
    process.env.WEB_INTERNAL_URL = 'http://web.test';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    product = new Product({ name: 'Haar', sellerId: SELLER, price: 100, stock: 3, slug: 'haar', status: 'active', isActive: true });
    vi.spyOn(product, 'save').mockResolvedValue(product);
    vi.spyOn(product, 'populate').mockResolvedValue(product);
    vi.spyOn(Product, 'findOne').mockResolvedValue(product);
    vi.spyOn(require('../models/Inventory'), 'create').mockResolvedValue({});
    vi.spyOn(require('../utils/listingTemplate'), 'applyAttributes').mockResolvedValue({});
    vi.spyOn(require('../models/Seller'), 'findOne').mockImplementation(() => chainableQuery({ application: { gstMode: 'none' } }));
  });
  afterEach(() => {
    delete process.env.WEB_REVALIDATE_TOKEN;
    delete process.env.WEB_INTERNAL_URL;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('suspending, activating and a break all go through forget(), which drops the catalogue', () => {
    require('../utils/hiddenSellers').forget();
    expect(tagsSent()).toEqual([['http://web.test/_revalidate', 'catalogue']]);
  });

  const c = require('../controllers/sellerController');
  const req = (body = {}) => ({ params: { productId: 'p1' }, user: { _id: SELLER, id: SELLER }, body });
  for (const [what, run] of [
    ['hiding or re-pricing', () => c.updateProduct(req({ isActive: false, price: 90 }), res())],
    ['deleting', () => c.deleteProduct(req(), res())],
    ['changing the stock', () => c.updateStock(req({ stock: 0 }), res())],
  ]) {
    it(`${what} drops it, after the save and not before`, async () => {
      product.save.mockImplementation(async () => { expect(tagsSent()).toEqual([]); return product; });
      await run();
      expect(product.save).toHaveBeenCalled();
      expect(tagsSent().map(([, tag]) => tag)).toEqual(['catalogue']);
    });
  }
});
