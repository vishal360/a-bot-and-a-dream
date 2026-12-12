import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Request header that carries the operator session token on every state-changing POST. */
export const OPERATOR_HEADER = 'x-algory-operator';
/** URL fragment key used once to hand a generated token to the browser (`#operator=<token>`). */
export const OPERATOR_FRAGMENT_KEY = 'operator';

const ENV_KEY = 'ALGORY_OPERATOR_TOKEN';
const MAX_TOKEN_CHARS = 256;
const WEAK_TOKEN = `${ENV_KEY} must be at least 32 random bytes encoded as base64url (43+ chars) or hex (64+ chars)`;
const NOT_SHOWN = `Operator session: token not shown because stdout is not a terminal. Start the dashboard with the launcher (Dashboard.cmd) or set ${ENV_KEY}.`;
const ALREADY_SHOWN = 'Operator session: token already shown once; restart the server for a new operator session.';
const SUPPLIED = 'Operator session: launcher-supplied token in use';
/** Lifetime of a bootstrap code, counted from minting. */
export const BOOTSTRAP_CODE_TTL_MS = 60_000;
/** Redeemed browser-token digests kept per process; the oldest is dropped first. */
export const MAX_BROWSER_TOKENS = 8;

export type OperatorSession = {
  readonly source: 'generated' | 'supplied';
  /** True only for the exact session token; null, non-string and oversized values are refused. */
  verify(header: string | null | undefined): boolean;
  /** One-time `#operator=` URL for a generated token; null afterwards and always null for a supplied token. */
  takeBootstrapUrl(port: number): string | null;
  /** Startup banner line. The token appears only when interactive (stdout is a TTY) and only once. */
  bannerLine(port: number, interactive: boolean): string;
  /**
   * Mints a one-time bootstrap code (32 random bytes, base64url) and replaces any outstanding code. The server routes
   * this only behind the operator-token guard, so only a caller holding the operator token can mint.
   */
  mintBootstrapCode(now?: number): string;
  /**
   * Exchanges the outstanding code, if it matches and is younger than 60 s, for a new browser token, and consumes it.
   * Returns null for anything else. A code never passes verify() itself.
   */
  redeemBootstrapCode(code: unknown, now?: number): string | null;
};

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

function acceptable(token: string): boolean {
  if (token.length > MAX_TOKEN_CHARS || !/^[A-Za-z0-9_-]+$/.test(token)) return false;
  if (new Set(token).size < 10) return false;
  return /^[0-9a-fA-F]+$/.test(token) ? token.length >= 64 : token.length >= 43;
}

/**
 * Per-process operator session token for the local control plane.
 *
 * Policy: the token lives only in this process. It is never persisted and never logged; a generated
 * token is shown once, and only to an interactive terminal, then its plaintext is dropped. Verification
 * compares sha256 digests with timingSafeEqual. A supplied `ALGORY_OPERATOR_TOKEN` is deleted from the
 * environment as soon as it is read (also when it is rejected), so child processes never inherit it.
 * A weak supplied token fails startup with a message that does not echo the value.
 *
 * Bootstrap fallback (plan 01-15): some browsers drop the `#operator=` fragment when Windows opens a URL. A bootstrap
 * code is a single-use, 60-second capability that only a caller holding the operator token can mint. The launcher opens
 * `/?bootstrap=<code>` and the page exchanges it once for its own browser token, so the operator token never appears in
 * a URL. At most one code is outstanding. Codes and browser tokens are kept only as sha256 digests (at most 8 browser
 * tokens), are never printed or persisted, and every comparison uses timingSafeEqual.
 */
export function createOperatorSession(env: Record<string, string | undefined> = process.env, random: (size: number) => Buffer = randomBytes): OperatorSession {
  const supplied = env[ENV_KEY];
  delete env.ALGORY_OPERATOR_TOKEN;
  const source: OperatorSession['source'] = supplied === undefined ? 'generated' : 'supplied';
  if (supplied !== undefined && !acceptable(supplied)) throw new Error(WEAK_TOKEN);
  let plaintext: string | null = supplied === undefined ? random(32).toString('base64url') : null;
  const expected = digest(supplied ?? plaintext!);
  let pendingCode: { digest: Buffer; mintedAt: number } | null = null;
  const browserTokens: Buffer[] = [];
  const takeBootstrapUrl = (port: number) => {
    if (plaintext === null) return null;
    const url = `http://127.0.0.1:${port}/#${OPERATOR_FRAGMENT_KEY}=${plaintext}`;
    plaintext = null;
    return url;
  };
  return {
    source,
    verify(header) {
      if (typeof header !== 'string' || header.length === 0 || header.length > MAX_TOKEN_CHARS) return false;
      const candidate = digest(header);
      let ok = timingSafeEqual(candidate, expected);
      for (const browser of browserTokens) ok = timingSafeEqual(candidate, browser) || ok;
      return ok;
    },
    takeBootstrapUrl,
    bannerLine(port, interactive) {
      if (source === 'supplied') return SUPPLIED;
      if (!interactive) { plaintext = null; return NOT_SHOWN; }
      const url = takeBootstrapUrl(port);
      return url === null ? ALREADY_SHOWN : 'Operator session: ' + url;
    },
    mintBootstrapCode(now = Date.now()) {
      const code = randomBytes(32).toString('base64url');
      pendingCode = { digest: digest(code), mintedAt: now };
      return code;
    },
    redeemBootstrapCode(code, now = Date.now()) {
      if (pendingCode === null || typeof code !== 'string' || code.length === 0 || code.length > MAX_TOKEN_CHARS) return null;
      const age = now - pendingCode.mintedAt;
      // Expired, or the clock moved backwards: fail closed and drop the code.
      if (!(age >= 0 && age < BOOTSTRAP_CODE_TTL_MS)) { pendingCode = null; return null; }
      if (!timingSafeEqual(digest(code), pendingCode.digest)) return null;
      pendingCode = null;
      const browser = randomBytes(32).toString('base64url');
      browserTokens.push(digest(browser));
      if (browserTokens.length > MAX_BROWSER_TOKENS) browserTokens.shift();
      return browser;
    },
    toJSON: () => ({ source }),
    toString: () => `[OperatorSession ${source}]`,
  } as OperatorSession;
}
