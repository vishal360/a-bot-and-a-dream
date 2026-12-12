/**
 * Browser side of the operator session (STAB-08). The launcher opens `/#operator=<token>`; the fragment is never
 * sent to the server. The token is kept in sessionStorage only, which is scoped to this origin (host and port) and
 * this tab, and the fragment is removed from the address bar and history entry as soon as it is read.
 * The literals below duplicate src/operator-session.ts on purpose so server code stays out of the browser bundle.
 */
const FRAGMENT_KEY = 'operator';
const STORAGE_KEY = 'algory.operator';
const HEADER_NAME = 'X-Algory-Operator';
/** base64url, as minted by the server; anything else could not be sent as a header value. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,512}$/;

/** Reads `#operator=` into sessionStorage and strips the fragment. Returns true only when a token was stored. */
export function captureOperatorToken(win: Pick<Window, 'location' | 'history' | 'sessionStorage'> = window): boolean {
  const params = new URLSearchParams(win.location.hash.slice(1));
  if (!params.has(FRAGMENT_KEY)) return false;
  const value = params.get(FRAGMENT_KEY) ?? '';
  win.history.replaceState(null, '', win.location.pathname + win.location.search);
  if (!TOKEN_PATTERN.test(value)) return false;
  win.sessionStorage.setItem(STORAGE_KEY, value);
  return true;
}

/** Header object to spread into every POST; empty when no session token is stored, so the server refuses with 401. */
export function operatorHeaders(storage: Pick<Storage, 'getItem'> = sessionStorage): Record<string, string> {
  const value = storage.getItem(STORAGE_KEY);
  return value ? { [HEADER_NAME]: value } : {};
}
