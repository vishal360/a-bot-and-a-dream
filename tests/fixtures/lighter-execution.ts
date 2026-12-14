// Isolation: fake signer and scripted injected fetch only; no network, no signer binary, no real key.
import type { LighterTestnetWasm, TestnetAdapterOptions } from '../../src/lighter-testnet-adapter';
import type { VenueOrderRequest } from '../../src/venue';
import type { LighterInstrument } from '../../src/venue-precision';
import { createLighterTestnetVenue } from '../../src/venue-lighter';
import { attachLighterExecution, type UnresolvedSignedTransaction } from '../../src/venue-lighter-execution';

export const FAKE_KEY = 'FAKE_TEST_KEY_NEVER_REAL';
export const EXEC_NOW = Date.parse('2026-12-09T13:31:01Z');
export const TESTNET_BTC_ROW = { symbol: 'BTC', market_id: 4096, market_type: 'perp', status: 'active', is_frozen: false, size_decimals: 5, price_decimals: 1,
  supported_size_decimals: 5, supported_price_decimals: 1, supported_quote_decimals: 6, min_base_amount: '0.00020', min_quote_amount: '10.000000' };

/** One scripted HTTP reply. 'timeout' never settles until the adapter aborts it; 'non-json' returns an unparsable body. */
export type Reply = { status?: number; body: unknown } | 'timeout' | 'non-json';
export const reply = {
  accepted: (hash: string): Reply => ({ body: { code: 200, tx_hash: hash } }),
  rejected: { body: { code: 21111, message: 'fixture: rejected before application' } } as Reply,
  found: (hash: string): Reply => ({ body: { code: 200, hash, status: 2 } }),
  /** A 400 lookup reply; it reads as `unreadable` while LIGHTER_TX_NOT_FOUND_CODES is empty. */
  notFound: { status: 400, body: { code: 21500, message: 'fixture: transaction not found' } } as Reply,
  missingHash: { body: { code: 200 } } as Reply,
};
export const lookupUrl = (hash: string) => `https://api.testnet.lighter.xyz/api/v1/tx?by=hash&value=${encodeURIComponent(hash)}`;

/** Parses the testnet BTC row through the venue's own instruments capability. */
export function testnetInstrument(row: Record<string, unknown> = TESTNET_BTC_ROW, fetchedAt = EXEC_NOW): LighterInstrument {
  const parsed = createLighterTestnetVenue({ request: (async () => { throw new Error('unexpected request'); }) as unknown as typeof fetch })
    .capability('instruments').parse({ code: 200, order_book_details: [row] }, { marketId: 4096, now: fetchedAt, fetchedAt });
  if (!parsed.ok) throw new Error(parsed.detail);
  return parsed.instrument;
}

export type HarnessOptions = {
  replies?: Reply[]; hashes?: string[]; now?: () => number;
  /** A fixed record, or a live getter the test can swap (the client re-reads it on every validate and submit). */
  instruments?: Record<string, LighterInstrument> | (() => Record<string, LighterInstrument>);
  /** Durable gate seed; defaults to the harness `durable` list, which `submit` fills the way the coordinator would. */
  unresolved?: () => readonly UnresolvedSignedTransaction[]; accountIndex?: number; keyIndex?: number;
  /** Base venue REST request; defaults to one that records the URL and refuses. */
  venueRequest?: typeof fetch;
};

/** Execution-attached testnet venue over a scripted fetch and a fake signer that records every nonce it is handed. */
export function executionHarness(options: HarnessOptions = {}) {
  const replies = [...(options.replies ?? [])], hashes = [...(options.hashes ?? [])];
  const http: { url: string; method: string; body: string }[] = [], events: string[] = [], signerCalls: unknown[][] = [], signerNonces: number[] = [];
  const venueRequests: string[] = [];
  /** Stand-in for ExecutionCoordinator durable state: unknown orders until a test reconciles them by removing the row. */
  const durable: UnresolvedSignedTransaction[] = [];
  let signed = 0;
  const signer: LighterTestnetWasm = {
    CreateClient: () => ({}),
    SignCreateOrder(...args) {
      signerCalls.push(args); signerNonces.push(args[16] as number); signed++;
      const txHash = hashes.shift() ?? `0xsignedhash${String(signed).padStart(2, '0')}`;
      events.push(`sign:${txHash}`);
      return { txType: 14, txInfo: '{"signed":"fake"}', txHash };
    },
    SignCancelOrder: () => ({ txType: 15, txInfo: '{"cancel":"fake"}' }),
  };
  const request = (async (input: unknown, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? 'GET';
    http.push({ url, method, body: init?.body === undefined ? '' : String(init.body) });
    events.push(`http:${method} ${new URL(url).pathname}`);
    const next = replies.shift();
    if (next === undefined) throw new Error(`unscripted request ${method} ${url}`);
    if (next === 'timeout') return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    if (next === 'non-json') return new Response('not json');
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  }) as unknown as typeof fetch;
  const adapter: TestnetAdapterOptions = { sessionOptIn: true, environment: 'testnet', chainId: 300, privateKey: FAKE_KEY,
    keyIndex: options.keyIndex ?? 4, accountIndex: options.accountIndex ?? 7, signer, request, timeoutMs: 100 };
  const base = createLighterTestnetVenue({ request: options.venueRequest ?? (async (input: unknown) => { venueRequests.push(String(input)); throw new Error('venue REST not scripted'); }) as unknown as typeof fetch });
  const venue = attachLighterExecution(base, {
    adapter, instruments: typeof options.instruments === 'function' ? options.instruments : (fixed => () => fixed)(options.instruments ?? { BTC: testnetInstrument() }), now: options.now ?? (() => EXEC_NOW), unresolved: options.unresolved ?? (() => durable),
  });
  const order = (patch: Partial<VenueOrderRequest> = {}): VenueOrderRequest => ({
    clientId: 'A', symbol: 'BTC', side: 'buy', quantity: '0.00100', worstPrice: '100000.0', reduceOnly: false, orderType: 'limit', nonce: 40,
    assertCurrentLease: () => {}, recordSignedTransaction: hash => { events.push(`record:${hash}`); }, ...patch,
  });
  const client = venue.capability('execution');
  /** Direct client submit that records an `unknown` outcome in `durable`, as the coordinator does after send throws. */
  const submit = async (patch: Partial<VenueOrderRequest> = {}) => {
    const request = order(patch), outcome = await client.submitIoc(request);
    if (outcome.status === 'unknown' && !durable.some(row => row.clientId === request.clientId))
      durable.push({ clientId: request.clientId, signedTxHash: outcome.txHash ?? null, reduceOnly: request.reduceOnly });
    return outcome;
  };
  return { venue, client, base, adapter, replies, http, events, signerCalls, signerNonces, venueRequests, durable, order, submit };
}
