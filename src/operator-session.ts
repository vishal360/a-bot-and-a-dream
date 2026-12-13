import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Every accepted body must only tighten controls: latch openings, pause one bot,
 * withdraw automation, or revoke agent promotion. Never include mixed commands,
 * order entry or reset. Phase 6 flatten must prove it cannot open or reverse
 * a position before its dedicated route can be added. */
export const TIGHTEN_ONLY_ROUTES: ReadonlySet<string> = new Set([
  '/api/halt', '/api/fleet/disable', '/api/fleet/pause', '/api/agents/disable', '/api/agents/lock',
]);
export const isTightenOnlyRoute = (pathname: string) => TIGHTEN_ONLY_ROUTES.has(pathname);

/** Request header that carries the operator session token on protected dashboard POSTs. */
export const OPERATOR_HEADER = 'x-algory-operator';
/** URL fragment key used once to hand a generated token to the browser (`#operator=<token>`). */
export const OPERATOR_FRAGMENT_KEY = 'operator';

const ENV_KEY = 'ALGORY_OPERATOR_TOKEN';
const DIGEST_ENV_KEY = 'ALGORY_OPERATOR_TOKEN_SHA256';
const MAX_TOKEN_CHARS = 256;

// A startup digest conceals the original length and alphabet. Enforce the same
// minimum strength when the candidate is presented, even if its hash matches.
function acceptableOperatorToken(token: string) {
  if (token.length > MAX_TOKEN_CHARS || !/^[A-Za-z0-9_-]+$/.test(token) || new Set(token).size < 10) return false;
  return /^[0-9a-fA-F]+$/.test(token) ? token.length >= 64 : token.length >= 43;
}

const NOT_SHOWN = `Operator session: token not shown because stdout is not a terminal. Start the dashboard with the launcher (Dashboard.cmd) or set ${DIGEST_ENV_KEY}.`;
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

/** Windows environment names are case-insensitive. Copy only string entries for explicit child environments. */
export function withoutOperatorSecrets(env: Record<string, string | undefined> = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => {
    const name = entry[0].toUpperCase();
    return typeof entry[1] === 'string' && name !== ENV_KEY && name !== DIGEST_ENV_KEY;
  }));
}

/**
 * Bun on Windows can give default children and Workers the startup environment even after process.env changes.
 * Plaintext must never enter the server environment. The launcher supplies only a SHA-256 digest. This also
 * protects engine-pinned default spawns in src/research-jobs.ts and src/btc-statistics-worker.ts if invoked.
 * Generated tokens are shown once to an interactive terminal. Verification compares digests with timingSafeEqual.
 *
 * Bootstrap fallback (plan 01-15): some browsers drop the `#operator=` fragment when Windows opens a URL. A bootstrap
 * code is a single-use, 60-second capability that only a caller holding the operator token can mint. The launcher opens
 * `/?bootstrap=<code>` and the page exchanges it once for its own browser token, so the operator token never appears in
 * a URL. At most one code is outstanding. Codes and browser tokens are kept only as sha256 digests (at most 8 browser
 * tokens), are never printed or persisted, and every comparison uses timingSafeEqual.
 */
export function createOperatorSession(env: Record<string, string | undefined> = process.env, random: (size: number) => Buffer = randomBytes): OperatorSession {
  let hasPlaintext = false;
  const digests: (string | undefined)[] = [];
  for (const key of Object.keys(env)) {
    const name = key.toUpperCase();
    if (name === ENV_KEY) hasPlaintext = true;
    else if (name === DIGEST_ENV_KEY) digests.push(env[key]);
    else continue;
    delete env[key];
  }
  if (hasPlaintext) throw new Error("ALGORY_OPERATOR_TOKEN is refused: Bun passes the server's startup environment to every child process and Worker, so a plaintext token there would leak. Pass ALGORY_OPERATOR_TOKEN_SHA256 (sha256 hex of the token) instead.");
  const supplied = digests[0];
  if (digests.length && (digests.length !== 1 || !supplied || !/^[0-9a-f]{64}$/.test(supplied) || new Set(supplied).size < 10)) {
    throw new Error('ALGORY_OPERATOR_TOKEN_SHA256 must be the lowercase sha256 hex of a token of at least 32 random bytes');
  }
  const source: OperatorSession['source'] = supplied === undefined ? 'generated' : 'supplied';
  let plaintext: string | null = supplied === undefined ? random(32).toString('base64url') : null;
  const expected = supplied === undefined ? digest(plaintext!) : Buffer.from(supplied, 'hex');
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
      if (typeof header !== 'string' || !acceptableOperatorToken(header)) return false;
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
