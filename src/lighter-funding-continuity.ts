import type { verifyPublicFundingBundle } from './lighter-funding-bundle';
import { units } from './paper-math';
import { FUNDING_HOUR_SECONDS, requiredFundingHours, type ReplayFundingRow } from './replay-funding';

export const MAX_FUNDING_CONTINUITY_BUNDLES = 32;
type VerifiedBundle = ReturnType<typeof verifyPublicFundingBundle>;
type Observation = { observedAt: number; manifestSha256: string };
type Boundary = { timestamp: number; valueE8: string; direction: ReplayFundingRow['direction']; observations: Observation[] };

export function verifyLighterBtcFundingContinuity(bundles: readonly VerifiedBundle[], request: { from: number; to: number; asOf: number }) {
  const { from, to, asOf } = request;
  if (![from, to, asOf].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e12) ||
      from % FUNDING_HOUR_SECONDS || to % FUNDING_HOUR_SECONDS || to + FUNDING_HOUR_SECONDS > asOf) {
    throw new Error('Expected aligned inclusive BTC hours and a cutoff at least one hour after the last boundary');
  }
  const expected = requiredFundingHours(from, to);
  if (!bundles.length || bundles.length > MAX_FUNDING_CONTINUITY_BUNDLES) throw new Error('A bounded list of verified funding bundles is required');
  const ordered = [...bundles].sort((a, b) => a.manifest.observedAt - b.manifest.observedAt || a.manifestSha256.localeCompare(b.manifestSha256));
  const pins = new Set<string>();
  const boundaries = new Map<number, Boundary>();
  const sources = ordered.map(({ manifest, history, manifestSha256 }) => {
    if (manifest.request.marketId !== 1 || manifest.request.symbol !== 'BTC') throw new Error('Expected a BTC market 1 bundle');
    if (manifest.observedAt > asOf) throw new Error(`Funding bundle was observed after the cutoff: ${manifestSha256}`);
    if (pins.has(manifestSha256)) throw new Error(`Duplicate funding bundle: ${manifestSha256}`);
    pins.add(manifestSha256);
    const rows = history.rows.filter(row => row.timestamp >= from && row.timestamp <= to);
    if (!rows.length) throw new Error(`Funding bundle has no rows in the requested interval: ${manifestSha256}`);
    const observation = { observedAt: manifest.observedAt, manifestSha256 };
    for (const { timestamp, value, direction } of rows) {
      const valueE8 = units(value, 8).toString();
      const earlier = boundaries.get(timestamp);
      if (!earlier) {
        boundaries.set(timestamp, { timestamp, valueE8, direction, observations: [observation] });
        continue;
      }
      if (earlier.valueE8 !== valueE8 || earlier.direction !== direction) {
        throw new Error(`Conflicting public funding at ${timestamp}: ${earlier.observations[0].manifestSha256} and ${manifestSha256}`);
      }
      earlier.observations.push(observation);
    }
    return { ...observation, from: manifest.request.from, to: manifest.request.to, sourceDigest: manifest.sourceDigest, coveredHours: rows.length };
  });
  const rows = expected.map(timestamp => {
    const row = boundaries.get(timestamp);
    if (!row) throw new Error(`Missing public funding boundary ${timestamp}`);
    return row;
  });
  return { schema: 'algory-lighter-btc-public-funding-continuity-v1', marketId: 1, symbol: 'BTC', from, to, asOf,
    unit: '1e-8-usdc-per-btc', totalHours: rows.length, repeatedlyObservedHours: rows.filter(row => row.observations.length > 1).length,
    sources, rows, authority: { authenticatedSettlement: false, finalityVerified: false, ordersAuthorized: false } } as const;
}
