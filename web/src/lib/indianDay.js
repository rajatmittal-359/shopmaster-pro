/**
 * The last second of a day in India, as the API stores it (27 Dec 2026).
 *
 * A date box gives "2026-12-31", and a server reads that as midnight UTC -
 * 5:30 in the morning here - so a coupon "valid until the 31st" was dead for
 * the whole of the 31st. The offset is written out rather than taken from the
 * browser, so the answer is the same on any machine. Empty = no end date.
 */
export const endOfIndianDay = (day) => (day ? new Date(`${day}T23:59:59+05:30`).toISOString() : null);
