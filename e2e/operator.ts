import { createHash, randomBytes } from 'node:crypto';
import { withoutOperatorSecrets } from '../src/operator-session';

/**
 * Per-run operator session for e2e servers (STAB-08). The token is minted once per Playwright worker process and
 * only its SHA-256 digest goes into the server environment. Plaintext is reserved for the browser and HTTP headers. Never log it or put it in a test title.
 */
export const operatorToken = randomBytes(32).toString('base64url');

/** Spawn environment for an e2e server that accepts this run's operator token. */
export function operatorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...withoutOperatorSecrets(env), ALGORY_OPERATOR_TOKEN_SHA256: createHash('sha256').update(operatorToken, 'utf8').digest('hex') };
}

/** Launcher-style URL: the browser moves `#operator=` into sessionStorage and strips it before the first render. */
export function operatorUrl(base: string, path = '/'): string {
  return base + path + '#operator=' + operatorToken;
}

/** Header for direct `page.request.post` calls, which do not see the page's sessionStorage. */
export const operatorHeader = { 'X-Algory-Operator': operatorToken };
