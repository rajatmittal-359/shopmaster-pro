/**
 * "₹1,250", " 1250 " and "1250" are all 1250. An empty box is null - never
 * 0, which is a price - and anything that is not a number is null too, so a
 * typo is refused by name instead of arriving at the server as NaN.
 */
export const toNumber = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[₹,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};

/**
 * What an edit says about stock: nothing, unless the seller touched the box.
 *
 * WHY (27 Dec 2026)
 *   Stock is the one field on a listing that changes by itself. The form sent
 *   back everything it had loaded, so a spelling fixed while two pieces sold
 *   put both of them back in the shop - and the next buyer paid for something
 *   that was not there. Shopify's admin and Amazon's Manage Inventory save
 *   only what was changed; a quantity nobody touched never travels.
 *
 *   `undefined` is left out by JSON, and the server leaves alone what it is
 *   not sent. A NEW product always says its stock.
 */
export const stockToSend = ({ editing, opened, typed }) => {
  const now = toNumber(typed);
  return editing && now === toNumber(opened) ? undefined : now;
};
