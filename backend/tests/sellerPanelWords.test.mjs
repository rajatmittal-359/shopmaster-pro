/**
 * What the seller's panel promises, and what it keeps (27 Dec 2026).
 *
 * `web/` has no runner of its own, so the plain parts are imported and the
 * components are read as text - the same as formSteps and robots here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const read = (f) => readFileSync(new URL(`../../web/src/${f}`, import.meta.url), 'utf8');

describe('a return pickup is booked by the seller, and every page says so', () => {
  it('no text says it books itself', async () => {
    const { LESSONS } = await import('../../web/src/config/lessons.js');
    const said = [JSON.stringify(LESSONS), read('components/seller/Issues.jsx'), read('lib/i18n.hi.js'), read('lib/i18n.hg.js')].join('\n');
    expect(said).not.toMatch(/books itself|pickup is being booked|पिकअप अपने आप बुक|पिकअप बुक हो रहा है|Pickup book ho raha hai/i);
  });

  it('both lessons name the button', async () => {
    const { LESSONS } = await import('../../web/src/config/lessons.js');
    for (const lang of ['hi', 'en']) {
      const lesson = LESSONS[lang].find((l) => l.href === '/seller/issues');
      expect(JSON.stringify(lesson.steps)).toContain('Book the pickup');
    }
  });

  it('the list says what is true of THIS return: to book, booked, or waiting for the admin', async () => {
    const { returnWords } = await import('../../web/src/lib/returnWords.js');
    expect(returnWords({ returnStage: 'requested' })[1]).toMatch(/Book the pickup/);
    expect(returnWords({ returnStage: 'requested', returnBookedAt: '2026-12-01' })[1]).toMatch(/courier collects it/i);
    expect(returnWords({ returnStage: 'requested', returnNeedsApproval: true })[1]).toMatch(/admin/i);
    expect(returnWords({ returnStage: 'received', replacementStage: 'due' })[1]).toMatch(/Send the replacement/);
    expect(returnWords({ returnStage: 'received', replacementStage: 'shipped' })[1]).toMatch(/on its way/i);
  });

  it('every one of those sentences is translated', async () => {
    const { RETURN_TEXTS } = await import('../../web/src/lib/returnWords.js');
    const HI = (await import('../../web/src/lib/i18n.hi.js')).default;
    const HG = (await import('../../web/src/lib/i18n.hg.js')).default;
    for (const text of RETURN_TEXTS) expect([text, Boolean(HI[text]), Boolean(HG[text])]).toEqual([text, true, true]);
  });

  it('the API sends the two facts the sentence needs', async () => {
    const Order = require('../models/Order');
    const SELLER = '6a93cf88fbb4f39f4a6d5618';
    const row = { _id: 'o1', items: [], fulfilments: [{ sellerId: SELLER, returnStage: 'requested', returnBookedAt: '2026-12-01', returnNeedsApproval: true, returnApprovedAt: null }] };
    const q = { populate: () => q, sort: () => q, lean: async () => [row] };
    const original = Order.find;
    Order.find = () => q;
    try {
      const res = { status() { return this; }, json(b) { this.body = b; } };
      await require('../controllers/panelController').sellerIssues({ user: { _id: SELLER } }, res);
      expect(res.body.returns[0]).toMatchObject({ returnBookedAt: '2026-12-01', returnNeedsApproval: true });
    } finally {
      Order.find = original;
    }
  });
});

describe('the seller\'s order page', () => {
  const page = read('components/seller/OrderDetail.jsx');

  it('empties a typed answer only after it was saved', () => {
    // `act` swallowed the error and the next line cleared the box, so a weak
    // network ate the seller's side of a dispute and its photos.
    const resets = page.match(/await act\([^\n]*?\)[^\n]*?set(Reply|Receipt|Proof)\(/g) || [];
    expect(resets).toHaveLength(3);
    for (const line of resets) expect(line).toMatch(/if \(await act\(|await act\([^\n]*\)\) set/);
  });

  it('has the button that sends the replacement, only while one is owed', () => {
    expect(page).toMatch(/replacementStage === 'due'/);
    expect(page).toMatch(/act\('\/return', \{ action: 'replace' \}\)/);
  });
});

describe('an admin\'s coupon lasts through its last day', () => {
  it('ends at 23:59:59 in India, whatever clock the browser is on', async () => {
    const { endOfIndianDay } = await import('../../web/src/lib/indianDay.js');
    expect(endOfIndianDay('2026-12-31')).toBe('2026-12-31T18:29:59.000Z');
    expect(endOfIndianDay('')).toBeNull();
    expect(read('components/admin/Coupons.jsx')).toMatch(/validUntil: endOfIndianDay\(form\.validUntil\)/);
    expect(read('components/seller/Promotions.jsx')).toMatch(/validUntil: endOfIndianDay\(form\.validUntil\)/);
  });

  it('offers only what the form can really make: a code the platform pays for', () => {
    // "The seller pays" needs a shop, the form never had one, and the server
    // refused it every time. A shop makes its own in Promotions.
    const form = read('components/admin/Coupons.jsx');
    expect(form).not.toMatch(/<option value="seller">/);
    expect(form).toMatch(/fundedBy: "platform"/);
  });
});
