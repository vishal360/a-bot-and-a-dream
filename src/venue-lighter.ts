/**
 * LighterVenue composes the pinned lighter-*.ts modules; it never imports execution code. Execution attaches only through
 * the Lighter execution attachment module (plan 02-09), which imports this module, never the reverse.
 *
 * The venue writes nothing to any store. Fees, the paper fill model and funding are the pinned implementations by
 * reference, never copies, so Paper keeps the exact behavior it has today.
 */
import type { Store } from './store';
import type { PaperVenue, Venue, VenueCapabilities, VenueCapabilityMap, VenueCapabilityName, VenueFees, VenueFunding, VenueInstruments, VenueMarketData, VenuePaperFill, VenueRest } from './venue';
import { LIGHTER_MAINNET, LIGHTER_TESTNET, assertLighterIdentity, type LighterIdentity } from './venue-identity';
import { parseLighterInstrument, roundOrder, type InstrumentVerdict } from './venue-precision';
import { LighterStream } from './lighter-stream';
import { LIGHTER_FEE_SCHEDULE, LIGHTER_REGULAR_IOC_TIERS } from './lighter-fee-schedule';
import { matchIocWithFee } from './paper-fee-matching';
import { PaperFunding } from './paper-funding';

/** Capability maps, fixed per network. Mainnet is public reads and paper only; testnet declares execution, attached separately. */
export const LIGHTER_CAPABILITIES: Readonly<{ mainnet: VenueCapabilities; testnet: VenueCapabilities }> = Object.freeze({
  mainnet: Object.freeze({ instruments: true, marketData: true, funding: true, fees: true, paperFill: true, execution: false }),
  testnet: Object.freeze({ instruments: true, marketData: false, funding: false, fees: true, paperFill: false, execution: true }),
});

/** Markets in Phase 2 scope: BTC perp on each network. Every other market is refused before parsing. */
const MARKET_SCOPE: Readonly<Record<LighterIdentity['network'], readonly number[]>> = Object.freeze({ mainnet: Object.freeze([1]), testnet: Object.freeze([4096]) });
const URL_OVERRIDES = ['url', 'baseUrl', 'baseURL', 'host', 'origin'];
const PAPER_CAPABILITIES: readonly VenueCapabilityName[] = ['instruments', 'funding', 'fees', 'paperFill'];

const FEES: VenueFees = Object.freeze({ schedule: LIGHTER_FEE_SCHEDULE, regularIocTiers: LIGHTER_REGULAR_IOC_TIERS });
const PAPER_FILL: VenuePaperFill = Object.freeze({ matchIocWithFee });
const FUNDING: VenueFunding = Object.freeze({ source: 'lighter-mainnet-fundings-1h', paperLedger: (store: Store) => new PaperFunding(store) });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const unavailable = (detail: string): InstrumentVerdict => ({ ok: false, reason: 'metadata-unavailable', detail });

function instruments(identity: LighterIdentity): VenueInstruments {
  const scope = MARKET_SCOPE[identity.network];
  return Object.freeze({
    parse(body: unknown, options: { marketId: number; now: number; fetchedAt: number }): InstrumentVerdict {
      const { marketId, now, fetchedAt } = options;
      if (!scope.includes(marketId)) return unavailable('market out of Phase 2 scope');
      if (!isRecord(body) || (body.code !== undefined && body.code !== 200) || !Array.isArray(body.order_book_details)) {
        return unavailable('orderBookDetails body has no order_book_details array');
      }
      const rows = body.order_book_details.filter(row => isRecord(row) && row.market_id === marketId);
      if (rows.length === 0) return unavailable(`market ${marketId} missing from orderBookDetails`);
      if (rows.length > 1) return unavailable(`market ${marketId} appears ${rows.length} times in orderBookDetails`);
      return parseLighterInstrument(rows[0], { marketId, now, fetchedAt });
    },
    round: roundOrder,
  });
}

function rest(identity: LighterIdentity, request: typeof fetch): VenueRest {
  return Object.freeze({
    get(path: string, init?: RequestInit): Promise<Response> {
      if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) throw new Error('Venue path refused');
      const url = identity.restBase + path;
      let origin: string;
      try { origin = new URL(url).origin; } catch { throw new Error('Venue path refused'); }
      if (origin !== identity.restBase) throw new Error('Venue path refused');
      // Paper's golden depends on this exact call: the URL string and the caller's init object, unchanged.
      return request(url, init);
    },
  });
}

/**
 * Builds the Lighter venue for a reviewed (restBase, chainId) pair. URL overrides are refused; the host comes only from
 * the identity table. Testnet takes no market data stream; its execution client attaches through
 * the Lighter execution attachment module (plan 02-09), which imports this module, never the reverse.
 */
export function createLighterVenue(options: { restBase: unknown; chainId: unknown; request: typeof fetch; marketData?: VenueMarketData | null }): Venue {
  const identity = assertLighterIdentity(options?.restBase, options?.chainId);
  if (typeof options.request !== 'function') throw new Error('Venue request must be a function');
  for (const key of URL_OVERRIDES) if (Object.hasOwn(options, key)) throw new Error('Venue URL overrides are forbidden');
  const label = `${identity.restBase}#${identity.chainId}`;
  const capabilities = LIGHTER_CAPABILITIES[identity.network];
  const marketData = options.marketData ?? null;
  if (marketData !== null && !capabilities.marketData) throw new Error(`Venue capability marketData not declared for ${label}`);
  const implementations: Omit<VenueCapabilityMap, 'execution'> = Object.freeze({
    instruments: instruments(identity), marketData, funding: FUNDING, fees: FEES, paperFill: PAPER_FILL,
  });
  return Object.freeze({
    identity, capabilities, rest: rest(identity, options.request),
    capability<K extends VenueCapabilityName>(name: K): VenueCapabilityMap[K] {
      if (!Object.hasOwn(capabilities, name) || capabilities[name] !== true) throw new Error(`Venue capability ${String(name)} not declared for ${label}`);
      if (name === 'execution') throw new Error(`Venue capability execution not attached for ${label}`);
      return implementations[name as Exclude<K, 'execution'>] as VenueCapabilityMap[K];
    },
  });
}

/** Server venue: mainnet with a LighterStream built from `stream`; `marketData` is the same instance capability('marketData') returns. */
export function createLighterMainnetVenue(options: { store: Store; request: typeof fetch; stream: ConstructorParameters<typeof LighterStream>[1] }): Venue & { readonly marketData: LighterStream } {
  const marketData = new LighterStream(options.store, options.stream);
  const venue = createLighterVenue({ restBase: LIGHTER_MAINNET.restBase, chainId: LIGHTER_MAINNET.chainId, request: options.request, marketData });
  return Object.freeze({ ...venue, marketData });
}

/** Testnet base venue: instruments and fees only until an execution client is attached. */
export function createLighterTestnetVenue(options: { request: typeof fetch }): Venue {
  return createLighterVenue({ restBase: LIGHTER_TESTNET.restBase, chainId: LIGHTER_TESTNET.chainId, request: options.request });
}

/** Mainnet venue for Paper's backward-compatible constructor; without a stream it runs in REST-depth mode (marketData null). */
export function lighterPaperVenue(options: { request: typeof fetch; stream?: VenueMarketData }): PaperVenue {
  return createLighterVenue({ restBase: LIGHTER_MAINNET.restBase, chainId: LIGHTER_MAINNET.chainId, request: options.request, marketData: options.stream ?? null });
}

/** Paper runs only on the Lighter mainnet identity with instruments, funding, fees and paperFill declared. */
export function assertPaperVenue(venue: Venue): PaperVenue {
  const identity = venue?.identity, capabilities = venue?.capabilities;
  const mainnet = !!identity && identity.venue === LIGHTER_MAINNET.venue && identity.network === LIGHTER_MAINNET.network &&
    identity.restBase === LIGHTER_MAINNET.restBase && identity.chainId === LIGHTER_MAINNET.chainId;
  if (!mainnet || !capabilities || !PAPER_CAPABILITIES.every(name => capabilities[name] === true) || typeof venue.capability !== 'function') {
    throw new Error('Paper requires the Lighter mainnet venue');
  }
  return venue;
}
