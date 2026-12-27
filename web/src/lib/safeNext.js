/**
 * Where ?next= may send a person after signing in: a path on this site, or home.
 *
 * Without the check our own sign-in form is an open redirect - the standard way
 * a phishing link borrows a real domain's credibility. The login and register
 * pages each carried a pattern refusing `https://` and `//`, and it let
 * `/\evil.example` through: a browser reads a backslash as a slash and drops
 * tabs and newlines, so that is `//evil.example` by the time it is followed
 * (27 Dec 2026).
 *
 * So the address is resolved by the rules a browser uses and kept only if it is
 * still ours. The host below is never visited; it stands in for "here".
 */
const HERE = 'https://here.invalid';

export const safeNext = (raw) => {
  if (typeof raw !== 'string' || !raw.startsWith('/')) return '/';
  try {
    const url = new URL(raw, HERE);
    // `/.//evil.example` resolves to the path `//evil.example`, which is another site the next time it is read.
    return url.origin === HERE && !url.pathname.startsWith('//') ? raw : '/';
  } catch {
    return '/';
  }
};
