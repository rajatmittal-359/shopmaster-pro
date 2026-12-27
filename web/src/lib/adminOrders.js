/** The plain parts of the admin's order list, here so they can be tested. */

/** One order by its id or number, or the list. A named order may be settled already, so it is never looked for under "needs me". */
export function ordersPath({ needsMe = false, find = '' } = {}) {
  const query = new URLSearchParams({ limit: '50' });
  if (find) query.set('find', find);
  else if (needsMe) query.set('needsMe', 'true');
  return `/admin/orders?${query}`;
}

const idOf = (x) => String(x?._id || x);

/**
 * What a person still has to transfer on this order: the lines the server
 * marked `owed`, added up the way markRefundSent adds them. `cashWith` names
 * the shops that took the cash at the door, so the admin knows who to ask.
 *
 * @returns {{amount: number, cashWith: string[]}|null} null when nothing is owed
 */
export function refundOwed(order) {
  const lines = (order.items || []).filter((i) => i.refundStatus === 'owed');
  if (!lines.length) return null;
  const shops = new Set(lines.map((i) => idOf(i.sellerId)));
  return {
    amount: Math.round(lines.reduce((n, i) => n + (i.refundAmount || 0), 0) * 100) / 100,
    cashWith: (order.fulfilments || [])
      .filter((f) => f.cashWithSeller && shops.has(idOf(f.sellerId)))
      .map((f) => f.shop?.name || 'the shop'),
  };
}
