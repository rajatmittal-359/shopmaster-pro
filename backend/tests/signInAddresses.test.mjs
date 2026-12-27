/**
 * Two addresses around the sign-in pages (27 Dec 2026): where ?next= may send
 * a person, and what the analytics tag is told about a page whose address is
 * itself a key.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { safeNext } from '../../web/src/lib/safeNext.js';
import { analyticsAddress } from '../../web/src/lib/analyticsAddress.js';

const source = (path) => readFileSync(new URL(`../../web/src/${path}`, import.meta.url), 'utf8');

describe('?next= stays on this site', () => {
  it.each(['/', '/cart', '/products/ring?size=7&color=Red', '/orders/1#track', '/shop?q=a//b'])('keeps %s', (path) => {
    expect(safeNext(path)).toBe(path);
  });

  it.each([
    '//evil.example', '/\\evil.example', '/\\/evil.example', '/\t/evil.example', '/\n\\evil.example', '/.//evil.example',
    'https://evil.example', 'javascript:alert(1)', '\\\\evil.example', 'cart', '', undefined, null, ['/cart'],
  ])('sends %j home instead', (raw) => {
    expect(safeNext(raw)).toBe('/');
  });

  it('is the one rule both pages use', () => {
    for (const page of ['app/login/page.js', 'app/register/page.js']) expect(source(page)).toMatch(/const next = safeNext\(/);
  });
});

describe('the address analytics is given', () => {
  const at = (path) => analyticsAddress(`https://shop.example${path}`);

  it('never carries a reset token, an email or a return path', () => {
    expect(at('/reset-password?token=abc123')).toBe('https://shop.example/reset-password');
    expect(at('/reset-password/?token=abc123#x')).toBe('https://shop.example/reset-password/');
    expect(at('/register?verify=someone%40example.com')).toBe('https://shop.example/register');
    expect(at('/login?next=%2Forders%2F1')).toBe('https://shop.example/login');
    expect(at('/anything?token=abc123&size=7')).toBe('https://shop.example/anything?size=7');
  });

  it('keeps what says where a visitor came from, and leaves every other page alone', () => {
    expect(at('/register?sell=1&verify=a&utm_source=insta&gclid=1')).toBe('https://shop.example/register?utm_source=insta&gclid=1');
    expect(at('/shop?q=red%20ring&color=Teal,Grey')).toBe('https://shop.example/shop?q=red%20ring&color=Teal,Grey');
    expect(analyticsAddress('')).toBe('');
  });

  it('is what the tag sends, on the page view and on every event after it', () => {
    const tag = source('components/analytics/GoogleAnalytics.jsx');
    expect(tag).not.toMatch(/page_location: window\.location/);
    expect(tag).not.toMatch(/searchParams\?\.toString/);
    expect(tag).toMatch(/gtag\('set'/);
  });
});
