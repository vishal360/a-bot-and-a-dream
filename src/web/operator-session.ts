/**
 * Browser side of the operator session (STAB-08). The launcher opens `/#operator=<token>`; the fragment is never
 * sent to the server. The token is kept in sessionStorage only, which is scoped to this origin (host and port) and
 * this tab, and the fragment is removed from the address bar and history entry as soon as it is read.
 * Bootstrap fallback (plan 01-15): when a browser drops the fragment, the launcher opens `/?bootstrap=<code>` instead.
 * The code is a single-use, 60-second capability; the page strips it from the address bar first, then exchanges it once
 * for its own browser token. The operator token never appears in a URL.
 * The literals below duplicate src/operator-session.ts on purpose so server code stays out of the browser bundle.
 */
const FRAGMENT_KEY = 'operator';
const STORAGE_KEY = 'algory.operator';
const HEADER_NAME = 'X-Algory-Operator';
/** base64url, as minted by the server; anything else could not be sent as a header value. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,512}$/;
const BOOTSTRAP_KEY = 'bootstrap';
/** A bootstrap code is exactly 32 random bytes in base64url. */
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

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

/**
 * Reads `?bootstrap=`, removes it from the address bar before any request, then exchanges it once at
 * /api/operator/bootstrap for a browser token kept in sessionStorage. Resolves true only when a token was stored;
 * a missing, malformed, refused or failed exchange stores nothing and resolves false.
 */
export async function redeemBootstrapCode(win: Pick<Window, 'location' | 'history' | 'sessionStorage'> = window, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const params = new URLSearchParams(win.location.search);
  if (!params.has(BOOTSTRAP_KEY)) return false;
  const code = params.get(BOOTSTRAP_KEY) ?? '';
  params.delete(BOOTSTRAP_KEY);
  const rest = params.toString();
  win.history.replaceState(null, '', win.location.pathname + (rest ? '?' + rest : '') + win.location.hash);
  if (!CODE_PATTERN.test(code)) return false;
  try {
    const response = await fetchFn('/api/operator/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    if (!response.ok) return false;
    const token = ((await response.json()) as { token?: unknown } | null)?.token;
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return false;
    win.sessionStorage.setItem(STORAGE_KEY, token);
    return true;
  } catch { return false; }
}

/** Header object to spread into every POST; empty when no session token is stored, so the server refuses with 401. */
export function operatorHeaders(storage: Pick<Storage, 'getItem'> = sessionStorage): Record<string, string> {
  const value = storage.getItem(STORAGE_KEY);
  return value ? { [HEADER_NAME]: value } : {};
}
