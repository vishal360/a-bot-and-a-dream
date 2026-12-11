import { canonicalBytes, sha256Hex } from '../../src/paper-release-manifest';

const first = 1_780_000_000 - 1_780_000_000 % 3600;
export const settlementBefore = new Date((first + 49 * 3600) * 1000).toISOString();

type Witness = { value: string; change: string | null };
type FixtureOptions = { credit?: Witness; debit?: Witness; alter?: (row: Record<string, unknown>) => Record<string, unknown> };

export function settlementFixture({
  credit = { value: '0.10000075', change: '0.100000' },
  debit = { value: '0.10000025', change: '-0.100001' },
  alter = row => row,
}: FixtureOptions = {}) {
  const samples = Array.from({ length: 48 }, (_, index) => ({ timestamp: first + index * 3600,
    beforeAtoms: ['100000000', '-100000000', '0'][index % 3], atBoundaryDeltaAtoms: index === 0 ? '50000000' : '0' }));
  const observations = samples.map((sample, i) => {
    if (i === 1) return credit;
    if (i === 3) return debit;
    if (i === 6) return { value: '0.1', change: '0.1' }; // Short payer, long inventory.
    if (i === 4) return { value: '0', change: '0' };
    return { value: '0.1', change: sample.beforeAtoms.startsWith('-') ? '0.1' : '-0.1' };
  });
  const publicRows = samples.map((row, i) => ({ timestamp: row.timestamp, value: observations[i].value, rate: i === 4 ? '0' : '0.0125', direction: i === 6 ? 'short' : 'long' }));
  const rows = samples.flatMap((sample, i) => {
    const { change } = observations[i];
    if (sample.beforeAtoms === '0' || change === null) return [];
    return [{ market_id: 1, timestamp: sample.timestamp, funding_id: i + 1,
      position_size: '1', position_side: sample.beforeAtoms.startsWith('-') ? 'short' : 'long', change, discount: '0',
      rate: i === 4 ? '0.000' : i === 6 ? '-0.000125' : '0.000125' }];
  });
  const pages = [canonicalBytes({ code: 200, position_fundings: rows.map(alter) })];
  const publicHistory = canonicalBytes({ code: 200, resolution: '1h', fundings: publicRows });
  const orderingWitness = Buffer.from('synthetic inventory and exact-timestamp receipt');
  const manifest = canonicalBytes({ schema: 'algory-lighter-btc-settlement-corroboration-v1', marketId: 1, symbol: 'BTC', feeTier: 'standard',
    accountSha256: 'a'.repeat(64), accountSettlementVerified: true, observedAt: new Date((first + 48 * 3600) * 1000).toISOString(),
    boundaryPolicy: 'pre-boundary-inventory', rounding: 'floor-micros', finalityLagSeconds: 3600,
    pageSha256: pages.map(sha256Hex), publicHistorySha256: sha256Hex(publicHistory), orderingWitnessSha256: sha256Hex(orderingWitness), boundarySamples: samples });
  return { manifest, pages, publicHistory, orderingWitness };
}
