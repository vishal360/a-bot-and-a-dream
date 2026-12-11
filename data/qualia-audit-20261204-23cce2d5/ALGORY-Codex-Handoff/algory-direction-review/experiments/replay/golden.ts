import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { evaluateBtcExecution, type BookObservation, type EvaluatorInput } from '../../upstream/src/btc-execution-evaluator';
import { replayFundingDigest } from '../../upstream/src/replay-funding';

const h = 3_600_000, t = Date.UTC(2026, 0, 1);
const out = process.argv[2];
if (!out) throw new Error('usage: bun golden.ts OUTPUT_DIR [INPUT_JSON]');
mkdirSync(out, { recursive: true });
const level = (price: string, size: string) => ({ price, size });
const book = (seq: number, offset: number, pub: number, askSize: string, other = false): BookObservation => ({
  seq, receivedMs: t + offset, publicationMs: t + pub, bids: [level('99.900', '1')],
  asks: [level('100.001', askSize), ...(other ? [level('100.005', '0.01000')] : [])],
});
const raw = {
  version: 1 as const, resolution: '1h' as const, market: { marketId: 1, symbol: 'BTC' },
  from: t / 1000, to: (t + h) / 1000, observedAt: (t + 2 * h) / 1000, source: 'https://fixture.invalid/public-funding',
  rows: [0, h].map(o => ({ timestamp: (t + o) / 1000, value: '0.03333333', direction: 'long' as const })),
};
const golden: EvaluatorInput = {
  identity: { venue: 'lighter', marketId: 1, symbol: 'BTC' }, market: { sizeDecimals: 5, priceDecimals: 3, minBaseAmount: '0.00100' },
  window: { fromMs: t, toMs: t + 2 * h },
  hours: [{ openTime: t, closeTime: t + h - 1, open: 100, high: 101, low: 99, close: 100, volume: 1 }],
  observations: [book(1, 250, 100, '1'), book(2, 300, 0, '1'), book(3, 350, 351, '1'),
    book(4, 400, 399, '0.00600'), book(5, 450, 449, '0.00600'), book(6, h, h, '1'), book(7, h + 300, h + 299, '0.01000')],
  funding: { ...raw, sourceDigest: replayFundingDigest(raw) },
  config: { capital: '1000', orderQuantity: '0.01000', feeBps: 2.8, latencyMs: 300, maxQuoteAgeMs: 2000,
    adverseCapBps: 10, maxDepthLevels: 5, attemptWindowMs: 1000, maxAttemptsPerIntent: 3 },
};
const cases = {
  golden,
  fresh_terminal: { ...golden, observations: [...golden.observations, book(8, 2 * h - 100, 2 * h - 200, '1')] },
  insufficient_cash: { ...golden, config: { ...golden.config, capital: '0.5' } },
  no_observations: { ...golden, observations: [] },
  interruption_prefix: { ...golden, observations: golden.observations.slice(0, 4) },
  depth_cap_discriminator: { ...golden, observations: [...golden.observations.slice(0, 4), book(5, 450, 449, '0.00600', true)],
    config: { ...golden.config, maxDepthLevels: 1 } },
};
const inputs: typeof cases = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : cases;
const dump = (name: string, item: unknown) => {
  const text = JSON.stringify(item, null, 2) + '\n';
  writeFileSync(`${out}/${name}`, text);
  console.log(name, createHash('sha256').update(text).digest('hex'));
};
dump('inputs.json', inputs);
const results = Object.fromEntries(Object.entries(inputs).map(([k, v]) => {
  const result = evaluateBtcExecution(v);
  return [k, { fundedLong: result.baselines.fundedLong, flat: result.baselines.flat, resultSha256: result.resultSha256 }];
}));
const prefix = (events: (typeof results.golden.fundedLong.events)) => events.filter(event => event.t <= t + 400);
if (JSON.stringify(prefix(results.golden.fundedLong.events)) !== JSON.stringify(prefix(results.interruption_prefix.fundedLong.events))) throw new Error('Interrupted replay changed observed prefix');
dump('algory.json', results);
