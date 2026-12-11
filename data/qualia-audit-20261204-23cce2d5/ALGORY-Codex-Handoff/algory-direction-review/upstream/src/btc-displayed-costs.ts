import type { extractBtcArchiveDepth } from './archive-audit';
import { matchIOC, units } from './paper-math';

type Projection = ReturnType<typeof extractBtcArchiveDepth>;

function quantiles(values: number[]) {
  if (values.length === 0) return null;
  values.sort((a, b) => a - b);
  const at = (p: number) => values[Math.ceil(values.length * p) - 1];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: values[values.length - 1] };
}

export function measureBtcDisplayedCosts(projection: Pick<Projection, 'request' | 'observations' | 'sha256' | 'archiveAuditSha256'>, sizes: string[]) {
  const { fromMs, toMs, sizeDecimals, priceDecimals, levels } = projection.request;
  const lotSizes = sizes.map(size => units(size, sizeDecimals));
  if (!sizes.length || sizes.length > 8 || lotSizes.some(size => size <= 0n) || new Set(lotSizes).size !== sizes.length) {
    throw new Error('Specify one to eight distinct positive BTC sizes at the captured precision');
  }
  const firstSecond = Math.ceil(fromMs / 1000), endSecond = Math.floor(toMs / 1000);
  const samples = new Map<number, Projection['observations'][number]>();
  for (const book of projection.observations) {
    const second = Math.floor(book.receivedMs / 1000);
    if (second >= firstSecond && second < endSecond) samples.set(second, book);
  }
  if (!samples.size) throw new Error('No displayed BTC books in complete seconds of the requested span');
  const spreadBps: number[] = [];
  const sizeResults = sizes.map((size, index) => ({ size, quantity: Number(lotSizes[index]) / 10 ** sizeDecimals,
    buy: [] as number[], sell: [] as number[] }));
  for (const book of samples.values()) {
    const levelsOf = (side: typeof book.bids) => side.map(level => ({ price: Number(level.price), quantity: Number(level.size) }));
    const bids = levelsOf(book.bids), asks = levelsOf(book.asks);
    if (!bids.length || !asks.length || bids[0].price >= asks[0].price) throw new Error('Expected uncrossed two-sided BTC book');
    const mid = (bids[0].price + asks[0].price) / 2;
    spreadBps.push((asks[0].price - bids[0].price) / mid * 10_000);
    for (const result of sizeResults) {
      const buy = matchIOC('buy', result.quantity, asks, sizeDecimals, priceDecimals, 0);
      const sell = matchIOC('sell', result.quantity, bids, sizeDecimals, priceDecimals, 0);
      if (!buy.canceled) result.buy.push((buy.price - mid) / mid * 10_000);
      if (!sell.canceled) result.sell.push((mid - sell.price) / mid * 10_000);
    }
  }
  const describe = (costs: number[]) => ({ fullDisplayed: costs.length, shortDisplayed: samples.size - costs.length,
    conditionalCostFromMidBps: quantiles(costs) });
  return { schema: 'algory-btc-displayed-costs-v1', qualification: 'offline-displayed-book-only', executionQualified: false,
    projectionSha256: projection.sha256, archiveAuditSha256: projection.archiveAuditSha256, fromMs, toMs, levels,
    sampling: 'last-received-book-in-each-complete-utc-second-no-carry',
    sampledSeconds: samples.size, unsampledSeconds: endSecond - firstSecond - samples.size,
    spreadBps: quantiles(spreadBps), sizes: sizeResults.map(row => ({ sizeBtc: row.size, buy: describe(row.buy), sell: describe(row.sell) })) };
}
