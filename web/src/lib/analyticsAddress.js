/**
 * The address of a page as the analytics tag may have it.
 *
 * A reset link IS a password for an hour, and the tag sent the full address of
 * every page - so the token went to Google and to anybody who can open the
 * shop's reports (27 Dec 2026). The sign-in pages carry an email (?verify=) or
 * where the person was going (?next=), which are not Google's business either.
 *
 * On those pages the query goes, except the words that say which post or ad
 * brought the visitor. On every other page only a `token` goes, whatever page
 * it turns up on; the rest is left exactly as it was.
 */
export const SIGN_IN_PAGES = /^\/(reset-password|forgot-password|register|login)(\/|$)/;
const CAMPAIGN = /^(utm_\w+|gclid|gbraid|wbraid|fbclid|srsltid)$/;

export const analyticsAddress = (href) => {
  let url;
  try {
    url = new URL(href);
  } catch {
    return href; // an empty referrer, most of the time
  }
  const signIn = SIGN_IN_PAGES.test(url.pathname);
  if (!signIn && !url.searchParams.has('token')) return href;

  for (const key of [...url.searchParams.keys()]) {
    if (key === 'token' || (signIn && !CAMPAIGN.test(key))) url.searchParams.delete(key);
  }
  if (signIn) url.hash = '';
  return url.toString();
};
