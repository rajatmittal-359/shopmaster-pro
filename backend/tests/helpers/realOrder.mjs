/**
 * An order built from the REAL model, with save() running the model's own
 * validation and hooks but writing nowhere.
 *
 * WHY (27 Dec 2026)
 *   Three money faults lived for months behind green tests, because those
 *   tests used plain objects: a plain object accepts cancelledBy 'platform',
 *   and the schema did not, so the save that every return-to-origin needs was
 *   refused only on the live site. A test about an order's money starts here.
 */
import { createRequire } from 'module';
import { vi } from 'vitest';

const require = createRequire(import.meta.url);
const mongoose = require('mongoose');
const Order = require('../../models/Order');

export const id = () => new mongoose.Types.ObjectId();

export const line = (sellerId, price, quantity = 1, more = {}) => ({
  productId: id(),
  sellerId,
  name: 'Test item',
  price,
  quantity,
  ...more,
});

export const realOrder = ({ items, parcels, shippingCharges = 0, ...more }) => {
  const goods = items.reduce((n, i) => n + i.price * i.quantity - (i.discountAmount || 0), 0);
  const order = new Order({
    customerId: id(),
    shippingAddressId: id(),
    paymentMethod: 'razorpay',
    paymentStatus: 'paid',
    razorpayPaymentId: 'pay_TEST',
    reservationStatus: 'consumed',
    totalAmount: goods + shippingCharges,
    shippingCharges,
    items,
    fulfilments: parcels || [...new Set(items.map((i) => String(i.sellerId)))].map((sellerId) => ({ sellerId, status: 'pending' })),
    ...more,
  });
  order.save = vi.fn(async () => {
    await order.validate();
    return order;
  });
  return order;
};
