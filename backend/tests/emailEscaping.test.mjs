/**
 * A name is text (27 Dec 2026). Names, shop names, product names and courier
 * words are typed by people and went into the mails as HTML, so a name could
 * be a link inside a genuine ShopMaster Pro mail.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const mails = require('../utils/emailTemplates');

const EVIL = '<a href="//evil.example">Verify</a>';
const ORDER = {
  _id: '507f1f77bcf86cd799439011', orderNumber: 'SMP-TEST-1', totalAmount: 100, paymentMethod: 'cod', paymentStatus: 'pending', fulfilments: [],
  items: [{ name: 'Ring', returnMode: 'R' }, { name: EVIL, returnMode: 'N' }],
};
const who = { name: EVIL };

const cases = {
  orderConfirmedEmail: () => mails.orderConfirmedEmail(ORDER, who),
  orderStatusEmail: () => mails.orderStatusEmail(ORDER, who, 'shipped'),
  passwordResetEmail: () => mails.passwordResetEmail(who, 'https://shop.example/reset-password?token=abc'),
  lowStockEmail: () => mails.lowStockEmail([{ name: EVIL, stock: 1 }], who),
  newOrderEmail: () => mails.newOrderEmail(ORDER, who),
  shippingNotificationEmail: () => mails.shippingNotificationEmail(ORDER, who, { courierName: EVIL, trackingNumber: EVIL }),
  commissionChangedEmail: () => mails.commissionChangedEmail({ businessName: EVIL }, { from: 8, to: 12 }),
};

describe('what people typed stays text in every mail', () => {
  it.each(Object.keys(cases))('%s', (name) => {
    const { html } = cases[name]();
    expect(html).not.toContain('<a href="//evil.example"');
    expect(html).toContain('&lt;a href=&quot;//evil.example&quot;&gt;Verify&lt;/a&gt;');
  });

  it('the plain-text half is not HTML, so a name there reads as it was typed', () => {
    expect(mails.passwordResetEmail({ name: "D'Souza & Co" }, 'https://shop.example/x').text).toContain("Hi D'Souza & Co,");
  });
});
