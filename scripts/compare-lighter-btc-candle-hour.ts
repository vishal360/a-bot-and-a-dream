/** Offline cross-check of one UTC hour; both source pins must come from custody outside the files. */
import { verifyBtcCandleBundle } from '../src/btc-candle-provenance';
import { BUCKET_MS, planPages, validatePage, type CandleRow } from '../src/lighter-candles';
import { inspectLighterBtcCandleHour } from './inspect-lighter-btc-candle-hour';
import { readBoundedCandleFile, readCandleBundle } from './verify-btc-candle-bundle';

const fields = ['t', 'o', 'h', 'l', 'c', 'v', 'V', 'i'] as const;
type Close = { closeMs: number; arrivalAfterCloseMs: number };

function summarizeArrival(closes: Close[]) {
  const sorted = closes.map(close => close.arrivalAfterCloseMs).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const rank = (fraction: number) => sorted[Math.ceil(fraction * sorted.length) - 1];
  const q1 = rank(0.25), q3 = rank(0.75);
  const upperFenceMs = q3 + 1.5 * (q3 - q1);
  return { count: sorted.length, minMs: sorted[0], p50Ms: rank(0.5), p95Ms: rank(0.95), maxMs: sorted.at(-1)!,
    quantiles: 'nearest-rank', lateOutlierRule: 'above Q3 + 1.5 * IQR', upperFenceMs,
    lateOutliers: closes.filter(row => row.arrivalAfterCloseMs > upperFenceMs)
      .map(({ closeMs, arrivalAfterCloseMs }) => ({ closeMs, arrivalAfterCloseMs })) };
}

export async function compareLighterBtcCandleHour(capturePath: string, capturePin: string, restDirectory: string, manifestPin: string) {
  const native = inspectLighterBtcCandleHour(readBoundedCandleFile(capturePath, 16 * 1024 * 1024), capturePin);
  const bundle = readCandleBundle(restDirectory, manifestPin);
  const rest = await verifyBtcCandleBundle({ ...bundle, verifiedAtMs: Date.now() });
  const { startMs, endMs } = native;

  // Only in-page rows are authoritative. Normalized klines omit quote volume and last trade ID.
  const restRows = new Map<number, CandleRow>();
  for (const page of planPages(rest.fromMs, rest.toMs, rest.candlesObservedAtMs)) {
    if (page.endMs <= startMs || page.startMs >= endMs) continue;
    const { inPage } = validatePage(bundle.pages[page.index - 1].toString('utf8'), page);
    for (const row of inPage) if (row.t >= startMs && row.t < endMs) restRows.set(row.t, row);
  }

  const rollovers = native.status === 'capture-incomplete' ? [] : native.rollovers;
  const discrepancies = [];
  let compared = 0;
  for (const { closed, closeMs } of rollovers) {
    const row = restRows.get(closed.t);
    if (!row) continue;
    compared++;
    for (const field of fields) {
      if (closed[field] !== row[field]) discrepancies.push({ closeMs, field, native: closed[field], rest: row[field] });
    }
  }
  const missingRestOpenTimesMs = [];
  for (let t = startMs; t < endMs; t += BUCKET_MS) if (!restRows.has(t)) missingRestOpenTimesMs.push(t);
  const complete = compared === (endMs - startMs) / BUCKET_MS &&
    (native.status === 'hourly-match' || native.status === 'hourly-mismatch');
  const mismatch = discrepancies.length > 0 || native.status === 'hourly-mismatch';
  return { schema: 'algory-lighter-btc-candle-hour-comparison-v1',
    status: !complete ? 'comparison-incomplete' : mismatch ? 'hour-mismatch' : 'hour-match',
    scope: { market: 'Lighter BTC perpetual', startMs, endMs, purpose: 'single-hour source feasibility',
      clock: 'local-wall-diagnostic', forwardParityProven: false, qualifiedForScoring: false, orderAuthority: false },
    native, rest, fields, comparedFiveMinuteRows: compared, missingRestOpenTimesMs, discrepancies,
    fiveMinuteArrivalAfterClose: summarizeArrival(rollovers), nativeHourlyArrivalAfterCloseMs: native.status === 'capture-incomplete' ? null : native.native?.arrivalAfterCloseMs ?? null };
}

if (import.meta.main) {
  try {
    const [path, capturePin, directory, manifestPin, ...extra] = Bun.argv.slice(2);
    if (!path || !directory || ![capturePin, manifestPin].every(pin => /^[a-f0-9]{64}$/.test(pin)) || extra.length) {
      throw new Error('Usage: bun scripts/compare-lighter-btc-candle-hour.ts <capture.ndjson> <trusted-capture-sha256> <rest-bundle-directory> <trusted-manifest-sha256>');
    }
    const report = await compareLighterBtcCandleHour(path, capturePin, directory, manifestPin);
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'hour-match') process.exitCode = 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
