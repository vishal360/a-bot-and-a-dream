/**
 * Date the Lighter identity table was last checked against the public API docs. Lighter exposes no version
 * endpoint, so the reviewed pairs are pinned as code together with this review date.
 */
export const LIGHTER_DOCS_REVIEWED_AT = '2026-12-14';
export const LIGHTER_DOCS_URL = 'https://docs.lighter.xyz/api';

/** Lighter mainnet: public reads only in this repository; no mainnet signing or order path exists. */
export const LIGHTER_MAINNET = Object.freeze({ venue: 'lighter', network: 'mainnet', restBase: 'https://mainnet.zklighter.elliot.ai', chainId: 304 } as const);
/**
 * Lighter testnet, chain 300. Chain 300 alone is not an identity (Robinhood Chain testnet also uses it), so the
 * host is pinned with it. The older undocumented testnet host is refused.
 */
export const LIGHTER_TESTNET = Object.freeze({ venue: 'lighter', network: 'testnet', restBase: 'https://api.testnet.lighter.xyz', chainId: 300 } as const);

/** A reviewed Lighter venue identity: the exact (restBase, chainId) pair, compared with === on both fields. */
export type LighterIdentity = typeof LIGHTER_MAINNET | typeof LIGHTER_TESTNET;

/** Returns the frozen identity for a reviewed pair; any other pair, including a near-miss string or a string chain ID, throws. */
export function assertLighterIdentity(restBase: unknown, chainId: unknown): LighterIdentity {
  for (const identity of [LIGHTER_MAINNET, LIGHTER_TESTNET]) if (restBase === identity.restBase && chainId === identity.chainId) return identity;
  throw new Error(`Venue identity (${String(restBase)}, ${String(chainId)}) is not a reviewed Lighter pair`);
}

const refused = () => Promise.reject(new Error('Venue request origin refused'));

function parse(input: RequestInfo | URL): URL | null {
  try { return new URL(input instanceof Request ? input.url : String(input)); } catch { return null; }
}

/**
 * Lighter family by registrable domain: lighter.xyz and elliot.ai (the mainnet host's parent), apex included. A fully
 * qualified trailing dot names the same host, so it is stripped first.
 */
function isLighterHost(hostname: string) {
  const host = hostname.replace(/\.+$/, '');
  return host === 'lighter.xyz' || host.endsWith('.lighter.xyz') || host === 'elliot.ai' || host.endsWith('.elliot.ai');
}

/**
 * Fetch for a single venue: refuses, before any I/O, every request whose origin is not the identity's restBase, and
 * forces redirect 'error' so a response cannot move the request to another origin.
 */
export function guardVenueFetch(identity: LighterIdentity, request: typeof fetch): typeof fetch {
  const guarded = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = parse(input);
    if (!url || url.origin !== identity.restBase) return refused();
    return request(input, { ...init, redirect: 'error' });
  };
  return Object.assign(guarded, { preconnect: (...args: Parameters<typeof fetch.preconnect>) => request.preconnect(...args) }) as typeof fetch;
}

/**
 * Fetch for server consumers that also call non-Lighter services (Operations reaches Alpaca and Binance through the
 * same request). Lighter-family hosts must match the identity's restBase exactly; every other parseable origin passes
 * through. Every request gets redirect 'error', because the guard sees only the first URL and a redirect from any
 * origin could otherwise reach a refused Lighter host. Operations makes plain GET API reads that do not rely on
 * redirects. Unparseable input is refused.
 */
export function guardLighterHosts(identity: LighterIdentity, request: typeof fetch): typeof fetch {
  const guarded = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = parse(input);
    if (!url) return refused();
    if (isLighterHost(url.hostname) && url.origin !== identity.restBase) return refused();
    return request(input, { ...init, redirect: 'error' });
  };
  return Object.assign(guarded, { preconnect: (...args: Parameters<typeof fetch.preconnect>) => request.preconnect(...args) }) as typeof fetch;
}
