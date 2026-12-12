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

export type OperatorSession = {
  readonly source: 'generated' | 'supplied';
  /** True only for the exact session token; null, non-string and oversized values are refused. */
  verify(header: string | null | undefined): boolean;
  /** One-time `#operator=` URL for a generated token; null afterwards and always null for a supplied token. */
  takeBootstrapUrl(port: number): string | null;
  /** Startup banner line. The token appears only when interactive (stdout is a TTY) and only once. */
  bannerLine(port: number, interactive: boolean): string;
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
 */
export function createOperatorSession(env: Record<string, string | undefined> = process.env, random: (size: number) => Buffer = randomBytes): OperatorSession {
  const supplied = env[ENV_KEY];
  delete env.ALGORY_OPERATOR_TOKEN;
  const source: OperatorSession['source'] = supplied === undefined ? 'generated' : 'supplied';
  if (supplied !== undefined && !acceptable(supplied)) throw new Error(WEAK_TOKEN);
  let plaintext: string | null = supplied === undefined ? random(32).toString('base64url') : null;
  const expected = digest(supplied ?? plaintext!);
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
      return timingSafeEqual(digest(header), expected);
    },
    takeBootstrapUrl,
    bannerLine(port, interactive) {
      if (source === 'supplied') return SUPPLIED;
      if (!interactive) { plaintext = null; return NOT_SHOWN; }
      const url = takeBootstrapUrl(port);
      return url === null ? ALREADY_SHOWN : 'Operator session: ' + url;
    },
    toJSON: () => ({ source }),
    toString: () => `[OperatorSession ${source}]`,
  } as OperatorSession;
}
