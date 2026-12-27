/**
 * The panel pages for rules the server already had (27 Dec 2026).
 *
 * `web/` has no runner of its own, so the plain parts are imported and the
 * components are read as text - the same as sellerPanelWords here.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'fs';

const at = (f) => new URL(`../../web/src/${f}`, import.meta.url);
const read = (f) => readFileSync(at(f), 'utf8');
const t = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]);

describe('the admin\'s order list', () => {
  it('asks for one order when a link names it, whatever tab it would open on', async () => {
    const { ordersPath } = await import('../../web/src/lib/adminOrders.js');
    expect(ordersPath({ needsMe: true })).toBe('/admin/orders?limit=50&needsMe=true');
    expect(ordersPath({ needsMe: false })).toBe('/admin/orders?limit=50');
    // An order that is already settled is not under "needs me", so both together find nothing.
    expect(ordersPath({ needsMe: true, find: 'SMP-1 & 2' })).toBe('/admin/orders?limit=50&find=SMP-1+%26+2');
  });

  it('reads the order from the address, inside the Suspense the build needs', () => {
    expect(read('components/admin/Orders.jsx')).toMatch(/useSearchParams\(\)/);
    expect(read('app/admin/orders/page.js')).toMatch(/<Suspense[\s\S]*<AdminOrders \/>[\s\S]*<\/Suspense>/);
  });
});

describe('a refund somebody has to send by hand', () => {
  const order = {
    items: [
      { refundStatus: 'owed', refundAmount: 499.5, sellerId: 'a' },
      { refundStatus: 'owed', refundAmount: 200.25, sellerId: { _id: 'b' } },
      { refundStatus: 'completed', refundAmount: 1000, sellerId: 'a' },
    ],
    fulfilments: [{ sellerId: 'a', cashWithSeller: false }, { sellerId: 'b', cashWithSeller: true, shop: { name: 'Second shop' } }],
  };

  it('adds up only the lines still owed, the same sum the server records', async () => {
    const { refundOwed } = await import('../../web/src/lib/adminOrders.js');
    expect(refundOwed(order).amount).toBe(699.75);
  });

  it('names the shop that is holding the cash', async () => {
    const { refundOwed } = await import('../../web/src/lib/adminOrders.js');
    expect(refundOwed(order).cashWith).toEqual(['Second shop']);
  });

  it('is nothing once it is sent', async () => {
    const { refundOwed } = await import('../../web/src/lib/adminOrders.js');
    expect(refundOwed({ items: [{ refundStatus: 'completed', refundAmount: 1000 }] })).toBeNull();
    expect(refundOwed({})).toBeNull();
  });

  it('is recorded from the list, with the reference', () => {
    const page = read('components/admin/Orders.jsx');
    expect(page).toMatch(/Refund to send by hand/);
    expect(page).toMatch(/\/refund-sent`, \{ method: 'POST', body: \{ reference/);
  });
});

describe('a link in a mail or a bell', () => {
  it('opens a page that exists', () => {
    const files = ['utils', 'controllers', 'jobs'].flatMap((dir) =>
      readdirSync(new URL(`../${dir}`, import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => readFileSync(new URL(`../${dir}/${f}`, import.meta.url), 'utf8'))
    );
    const rooms = new Set(files.join('\n').match(/url: `\/admin\/\w+\/\$\{/g).map((m) => m.split('/')[2]));
    expect([...rooms].sort()).toEqual(['orders', 'sellers']);
    for (const room of rooms) expect([room, existsSync(at(`app/admin/${room}/[id]/page.js`))]).toEqual([room, true]);
  });

  it('takes the order\'s id along', () => {
    expect(read('app/admin/orders/[id]/page.js')).toContain('redirect(`/admin/orders?find=${encodeURIComponent(id)}`)');
  });
});

describe('the payout line when the shop took the cash itself', () => {
  it('says so, in words and in all three languages', async () => {
    const { payoutLine } = await import('../../web/src/lib/payoutLine.js');
    const line = payoutLine({ state: 'with_you' }, t, String);
    expect(line).toMatch(/you have the cash/i);
    expect(line).not.toMatch(/with you$|^Payout:/);
    const HI = (await import('../../web/src/lib/i18n.hi.js')).default;
    const HG = (await import('../../web/src/lib/i18n.hg.js')).default;
    expect([Boolean(HI[line]), Boolean(HG[line])]).toEqual([true, true]);
  });
});

describe('refusing a return', () => {
  it('goes to the order page, where the photos are taken', () => {
    const queue = read('components/seller/OrderQueue.jsx');
    // The server answers 400 to this now: a refusal without photos does not count.
    expect(queue).not.toMatch(/action: 'reject'/);
    expect(queue).toMatch(/<Link href=\{`\/seller\/orders\/\$\{order\._id\}`\} \/>[\s\S]{0,80}\{t\('Refuse it'\)\}/);
  });
});

describe('the admin\'s sellers page', () => {
  const page = read('components/admin/Sellers.jsx');

  it('shows a refusal on the shop it is about, with the way to fix it', () => {
    expect(page).toMatch(/state\.sellerId === seller\._id/);
    expect(page.match(/Edit shop details for them/g).length).toBeGreaterThanOrEqual(2);
  });

  it('lets the admin edit a paused shop, which is where the nickname is missing', () => {
    expect(page).not.toMatch(/\(st === 'approved' \|\| waiting\) && <DropdownMenuItem onClick=\{\(\) => setEditing/);
  });

  it('asks for as much of a reason as the server does', () => {
    expect(page).toMatch(/minReason=\{4\}/);
  });
});

describe('the confirm dialog', () => {
  it('starts empty every time it opens', () => {
    // It is never unmounted: the reason given for one shop stayed chosen, unseen, for the next.
    expect(read('components/common/ActionDialog.jsx')).toMatch(/if \(open !== wasOpen\) \{[\s\S]{0,200}setChosen\(''\);[\s\S]{0,40}setText\(''\);/);
  });
});
