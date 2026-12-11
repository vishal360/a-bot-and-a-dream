/** Qualia bundle preflight and registered, isolated fixture rehearsal. */
import { lstatSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { HISTORY_COST_BPS, HISTORY_HOUR_MS, HISTORY_RULES, scoreHistoryPriceOnly, validateHistoryBars } from '../src/btc-history-screen';
import { verifyBtcHistorySchedule } from '../src/btc-history-schedule';
import { engineIdentity, sha256Hex, startCliTrial, TRIALS_DB_ENV } from '../src/research-trials';
import { researchHash } from '../src/research-lab';
import { assertSafePath } from '../src/path-safety';

const root = resolve(import.meta.dir, '..');
const manifestName = 'scoring-admission-manifest.json';
export const QUALIA_HISTORY_MANIFEST_SHA256 = '90679c9483bacbdbba41c6a9d711b95b864929cb5d0851208b6f9359184776a8';
export const defaultQualiaHistoryBundle = join(root, 'data', 'qualia-import-20261202', '02-history');

export function readVerifiedQualiaHistory(bundle: string) {
  const directory = assertSafePath(resolve(bundle));
  const read = (name: string, limit: number) => {
    const path = assertSafePath(resolve(directory, name), directory), stat = lstatSync(path);
    if (!stat.isFile() || stat.size > limit) throw new Error(`Invalid or oversized Qualia artifact: ${name}`);
    const bytes = readFileSync(path);
    if (bytes.length !== stat.size) throw new Error(`Qualia artifact changed during read: ${name}`);
    return bytes;
  };
  const bytes = read(manifestName, 32 * 1024);
  if (sha256Hex(bytes) !== QUALIA_HISTORY_MANIFEST_SHA256) throw new Error('Qualia admission proposal hash mismatch');
  const manifest: { artifact_sha256: Record<string, string> } = JSON.parse(bytes.toString('utf8'));
  const checkedText = new Map<string, string>();
  for (const [file, hash] of Object.entries(manifest.artifact_sha256)) {
    const artifact = read(file, 16 * 1024 * 1024);
    if (sha256Hex(artifact) !== hash) throw new Error(`Qualia artifact hash mismatch: ${file}`);
    if (['data/btcusdt-1h.csv', 'signal-positions.csv', 'dev-placebo-positions.csv'].includes(file)) checkedText.set(file, artifact.toString('utf8'));
  }
  const lines = checkedText.get('data/btcusdt-1h.csv')!.trimEnd().split(/\r?\n/).slice(1);
  const exactBars = lines.map(line => {
    const fields = line.split(',');
    const time = Number(fields[0]);
    if (Number(fields[6]) !== time + HISTORY_HOUR_MS - 1) throw new Error('Unexpected hourly close time in Qualia archive');
    return { time, open: fields[1], high: fields[2], low: fields[3], close: fields[4] };
  });
  const bars = exactBars.map(bar => ({ time: bar.time, open: Number(bar.open), close: Number(bar.close) }));
  validateHistoryBars(bars);
  const start = Date.UTC(2021, 0, 1), split = Date.UTC(2024, 0, 1), end = Date.UTC(2026, 0, 1);
  if (bars[0].time !== start || bars.at(-1)?.time !== end - HISTORY_HOUR_MS) throw new Error('Unexpected Qualia archive window');
  verifyBtcHistorySchedule(exactBars, checkedText.get('signal-positions.csv')!);
  const preflight = { status: 'preflight-verified', admission: 'pending', historicalScoring: 'deferred', manifestSha256: QUALIA_HISTORY_MANIFEST_SHA256,
    checkedArtifacts: Object.keys(manifest.artifact_sha256).length, hours: bars.length, causalScheduleRowsVerified: bars.length,
    developmentHours: (split - start) / HISTORY_HOUR_MS, validationHours: (end - split) / HISTORY_HOUR_MS };
  return { preflight, bars, positionsCsv: checkedText.get('signal-positions.csv')!, developmentPlacebosCsv: checkedText.get('dev-placebo-positions.csv')! };
}

function fixture() {
  const start = Date.UTC(2000, 0, 1);
  const bars = [{ open: 100, close: 110 }, { open: 112, close: 118 }, { open: 120, close: 100 },
    { open: 98, close: 108 }, { open: 109, close: 125 }, { open: 124, close: 121 }]
    .map((bar, i) => ({ ...bar, time: start + i * HISTORY_HOUR_MS }));
  const schedules = { breakout: [0, 1, 1, 0, 0, 1], 'daily-sma': [0, 0, 0, 1, 1, 1], pullback: [0, 0, 1, 1, 0, 0] };
  const config = { scope: 'synthetic-fixture', execution: 'next-open-price-only', funding: 'excluded',
    capital: 100_000, costs: HISTORY_COST_BPS, comparators: ['cash', 'buy-and-hold'] };
  const inputs = [{ role: 'fixture-bars', ref: 'synthetic-bars', sha256: researchHash(bars), count: bars.length },
    { role: 'fixture-signals', ref: 'synthetic-positions', sha256: researchHash(schedules), count: bars.length }];
  const candidates = HISTORY_RULES.flatMap(rule => HISTORY_COST_BPS.map(costBps => ({
    strategyId: rule, params: { costBps }, artifactHash: researchHash({ rule, positions: schedules[rule] }),
  })));
  // Unique local state. The rehearsal must never add attempts to the operator's research registry.
  const dir = join(root, 'data', 'btc-history-fixtures', randomUUID());
  mkdirSync(dir, { recursive: true });
  process.env[TRIALS_DB_ENV] = join(dir, 'trials.sqlite');
  const entry = 'scripts/btc-history-screen.ts';
  const trial = startCliTrial(root, { lane: 'history-walkforward', entry, candidates, inputs, config,
    membership: { mode: 'enumerated' }, inputDigest: researchHash({ inputs, config }), engine: engineIdentity(root, [entry]) });
  const rows = HISTORY_COST_BPS.flatMap(costBps => {
    const hold = scoreHistoryPriceOnly(bars, bars.map(() => 1), config.capital, costBps);
    return HISTORY_RULES.map(rule => {
      const candidate = scoreHistoryPriceOnly(bars, schedules[rule], config.capital, costBps);
      return { rule, costBps, candidate, hold, excessVsCash: candidate.netReturn, excessVsHold: candidate.netReturn - hold.netReturn };
    });
  });
  const result = JSON.stringify({ trialId: trial.id, config, canPromote: false, rows }, null, 2) + '\n';
  const path = join(dir, 'report.json');
  writeFileSync(path, result, { flag: 'wx' });
  trial.finish({ status: 'completed', outcome: 'synthetic-history-fixture', resultSha256: sha256Hex(result),
    resultRef: relative(root, path).replaceAll('\\', '/'), metrics: { evaluatedCandidateScenarios: rows.length } });
  trial.trials.close();
  console.log(JSON.stringify({ status: 'fixture-completed', trialId: trial.id, scenarios: rows.length, report: path }));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === '--fixture' && args.length === 1) fixture();
  else if (args[0] === '--preflight' && args.length <= 2) {
    console.log(JSON.stringify(readVerifiedQualiaHistory(args[1] ?? defaultQualiaHistoryBundle).preflight, null, 2));
  } else {
    console.error('Usage: bun scripts/btc-history-screen.ts --preflight [bundle-folder] | --fixture');
    process.exitCode = 2;
  }
}
