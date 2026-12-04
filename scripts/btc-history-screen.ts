/** Qualia bundle preflight and registered, isolated fixture rehearsal. */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { HISTORY_COST_BPS, HISTORY_HOUR_MS, HISTORY_RULES, scoreHistoryPriceOnly, validateHistoryBars } from '../src/btc-history-screen';
import { engineIdentity, sha256Hex, startCliTrial, TRIALS_DB_ENV } from '../src/research-trials';
import { researchHash } from '../src/research-lab';

const root = resolve(import.meta.dir, '..');
const manifestName = 'scoring-admission-manifest.json';
const manifestHash = '90679c9483bacbdbba41c6a9d711b95b864929cb5d0851208b6f9359184776a8';

function preflight(bundle: string) {
  const bytes = readFileSync(join(bundle, manifestName));
  if (sha256Hex(bytes) !== manifestHash) throw new Error('Qualia admission proposal hash mismatch');
  const manifest: { artifact_sha256: Record<string, string> } = JSON.parse(bytes.toString('utf8'));
  const checkedText = new Map<string, string>();
  for (const [file, hash] of Object.entries(manifest.artifact_sha256)) {
    const artifact = readFileSync(join(bundle, file));
    if (sha256Hex(artifact) !== hash) throw new Error(`Qualia artifact hash mismatch: ${file}`);
    if (file === 'data/btcusdt-1h.csv' || file === 'signal-positions.csv') checkedText.set(file, artifact.toString('utf8'));
  }
  const lines = checkedText.get('data/btcusdt-1h.csv')!.trimEnd().split(/\r?\n/).slice(1);
  const bars = lines.map(line => {
    const fields = line.split(',');
    return { time: Number(fields[0]), open: Number(fields[1]), close: Number(fields[4]) };
  });
  validateHistoryBars(bars);
  const start = Date.UTC(2021, 0, 1), split = Date.UTC(2024, 0, 1), end = Date.UTC(2026, 0, 1);
  if (bars[0].time !== start || bars.at(-1)?.time !== end - HISTORY_HOUR_MS) throw new Error('Unexpected Qualia archive window');
  const schedule = checkedText.get('signal-positions.csv')!.trimEnd().split(/\r?\n/);
  const columns = schedule.shift()!.split(',');
  if (schedule.length !== bars.length) throw new Error('Qualia schedule length mismatch');
  const offsets = ['breakout', 'daily_sma', 'pullback'].map(rule => [
    columns.indexOf(`${rule}_position`), columns.indexOf(`${rule}_decision`),
  ]);
  if (offsets.flat().some(index => index < 0)) throw new Error('Qualia schedule columns missing');
  let prior = ['0', '0', '0'];
  for (const [i, line] of schedule.entries()) {
    const fields = line.split(',');
    if (Number(fields[0]) !== bars[i].time || Number(fields[1]) !== bars[i].time + HISTORY_HOUR_MS ||
        offsets.some(([pos, decision], r) => fields[pos] !== prior[r] || !['0', '1'].includes(fields[decision]))) {
      throw new Error(`Unaligned Qualia schedule at row ${i + 1}`);
    }
    prior = offsets.map(([, decision]) => fields[decision]);
  }
  return { status: 'preflight-verified', admission: 'pending', historicalScoring: 'deferred', manifestSha256: manifestHash,
    checkedArtifacts: Object.keys(manifest.artifact_sha256).length, hours: bars.length,
    developmentHours: (split - start) / HISTORY_HOUR_MS, validationHours: (end - split) / HISTORY_HOUR_MS };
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

const args = process.argv.slice(2);
if (args[0] === '--fixture' && args.length === 1) fixture();
else if (args[0] === '--preflight' && args.length <= 2) {
  const bundle = args[1] ?? join(root, 'data', 'qualia-import-20261202', '02-history');
  console.log(JSON.stringify(preflight(bundle), null, 2));
} else {
  console.error('Usage: bun scripts/btc-history-screen.ts --preflight [bundle-folder] | --fixture');
  process.exitCode = 2;
}
