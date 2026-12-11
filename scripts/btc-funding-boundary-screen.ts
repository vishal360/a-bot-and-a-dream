/** Admit one fixed development hypothesis and its time-shifted control before calculating returns. */
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { BAR_MS, BOUNDARY_POLICY, screenBoundaryDevelopment } from '../src/btc-funding-boundary-screen';
import { writeFlushedFile } from '../src/backup-verification';
import type { Kline } from '../src/backtest-klines';
import { assertSafePath } from '../src/path-safety';
import { strictJsonParse } from '../src/paper-release-manifest';
import { researchHash, researchJson } from '../src/research-lab';
import { engineIdentity, ResearchTrials, sha256Hex, trialsPath, type TrialEngine } from '../src/research-trials';

const ROOT = resolve(import.meta.dir, '..');
const ENTRY = 'scripts/btc-funding-boundary-screen.ts';
const VERIFIER = 'research/verify_btc_funding_boundary_screen.py';
const CAMPAIGN_ID = 'd8ede268-3afc-43f6-8cca-0e2696593393';
const FIRST_ATTEMPT = { id: 'c8a7fadd-3f20-44e2-b656-b7670d8971a8',
  planSha256: '5ff3da7a51e144f433050902ea45234444e7e5990282fab08417c86910fdee43',
  ref: 'data/btc-funding-boundary-screen-20261205/plan.json' } as const;
const CANDLE_SHA = '2ec8ff3ba133a22c4f66ed586df6daeff63228839d0e82d4c99ffed762c13b9a';
const MANIFEST_SHA = 'c3b43f029b9bd683675db69165354330253761bc3a72830594dac0f2136e9f24';
const FROM_MS = Date.UTC(2026, 7, 30), TO_MS = Date.UTC(2026, 10, 28);
const CANDLES = (TO_MS - FROM_MS) / BAR_MS;
const AUTHORITY = { developmentOnly: true, modeledFills: false, accountFundingIncluded: false,
  validationOpened: false, holdoutAuthorized: false, paperAuthorized: false, ordersAuthorized: false } as const;
const REPORT = 'report.json';
const REPORT_SCHEMA = 'algory-btc-funding-boundary-screen-report-v1';
const encode = (value: unknown) => Buffer.from(`${researchJson(value)}\n`);

export function fundingBoundaryPlan(engine = engineIdentity(ROOT, [ENTRY, VERIFIER])) {
  return { schema: 'algory-btc-funding-boundary-screen-plan-v1', campaignId: CAMPAIGN_ID, retryOf: FIRST_ATTEMPT.id,
    data: { fromMs: FROM_MS, toMs: TO_MS, candles: CANDLES, candleSha256: CANDLE_SHA, manifestSha256: MANIFEST_SHA },
    authority: AUTHORITY, policy: BOUNDARY_POLICY, engine };
}

function read(path: string, bytesLimit: number) {
  const file = assertSafePath(resolve(path)), info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > bytesLimit) throw new Error('Expected a bounded ordinary input file');
  const bytes = readFileSync(file);
  if (bytes.length !== info.size) throw new Error('Input changed during read');
  return bytes;
}

export function verifyFundingBoundaryPlan(planBytes: Buffer, pin: string, mode: 'run' | 'inspect') {
  if (!/^[a-f0-9]{64}$/.test(pin) || sha256Hex(planBytes) !== pin) throw new Error('Campaign plan pin mismatch');
  const saved = strictJsonParse(planBytes) as { engine?: TrialEngine };
  if (!saved?.engine || !/^[a-f0-9]{64}$/.test(saved.engine.hash)) throw new Error('Missing frozen campaign engine');
  const { hash, ...engineBody } = saved.engine;
  const manifest = fundingBoundaryPlan(saved.engine);
  if (researchHash(engineBody) !== hash || !planBytes.equals(encode(manifest))) throw new Error('Campaign engine or fixed policy mismatch');
  if (mode === 'run' && fundingBoundaryPlan().engine.hash !== hash) {
    throw new Error('Current campaign engine differs from the freeze');
  }
  return manifest;
}

function load(planPath: string, pin: string, candlesPath: string, mode: 'run' | 'inspect') {
  const planBytes = read(planPath, 128 * 1024);
  const manifest = verifyFundingBoundaryPlan(planBytes, pin, mode);
  const candleBytes = read(candlesPath, 8 * 1024 * 1024);
  if (sha256Hex(candleBytes) !== CANDLE_SHA) throw new Error('Expected the fixed Lighter development candles');
  const inputs = [
    { role: 'development-plan', ref: 'plan.json', sha256: pin, bytes: planBytes.length },
    { role: 'lighter-candles', ref: 'klines.json', sha256: CANDLE_SHA, bytes: candleBytes.length, count: CANDLES },
    { role: 'lighter-candle-manifest', ref: 'manifest.json', sha256: MANIFEST_SHA },
    { role: 'initial-failed-plan', ref: FIRST_ATTEMPT.ref, sha256: FIRST_ATTEMPT.planSha256 },
  ];
  const candidates = [BOUNDARY_POLICY.id, BOUNDARY_POLICY.controlId].flatMap(id => BOUNDARY_POLICY.costBpsOneWay.map(costBps =>
    ({ strategyId: id, params: { costBps }, artifactHash: researchHash({ id, policy: manifest.policy, engine: manifest.engine.hash }) })));
  const inputDigest = researchHash({ inputs, policy: manifest.policy });
  const result = assertSafePath(join(dirname(resolve(planPath)), REPORT));
  return { manifest, candleBytes, result, inputs, candidates, inputDigest };
}

function run(planPath: string, pin: string, candlesPath: string) {
  const { manifest, candleBytes, result, inputs, candidates, inputDigest } = load(planPath, pin, candlesPath, 'run');
  if (existsSync(result)) throw new Error('Campaign already has a report');
  const priorBytes = read(join(ROOT, FIRST_ATTEMPT.ref), 128 * 1024);
  const prior = strictJsonParse(priorBytes) as { campaignId: string; data: unknown; policy: unknown; authority: unknown };
  if (sha256Hex(priorBytes) !== FIRST_ATTEMPT.planSha256 || prior.campaignId !== FIRST_ATTEMPT.id ||
      researchJson([prior.data, prior.policy, prior.authority]) !== researchJson([manifest.data, manifest.policy, manifest.authority])) {
    throw new Error('Retry changes the initially pinned data, authority, or research policy');
  }
  const bars = strictJsonParse(candleBytes) as Kline[];
  const trials = new ResearchTrials(trialsPath(ROOT));
  try {
    const initial = trials.get(FIRST_ATTEMPT.id);
    if (!trials.verify(initial.id) || initial.owner.entry !== ENTRY || initial.status !== 'failed' ||
        initial.terminal?.outcome !== 'development-screen-failed' || initial.terminal.resultSha256 ||
        !initial.inputs.some(input => input.role === 'development-plan' && input.sha256 === FIRST_ATTEMPT.planSha256)) {
      throw new Error('Retry requires the preserved failed initial attempt without a result');
    }
    const trial = trials.admit({ id: CAMPAIGN_ID, lane: 'history-walkforward', entry: ENTRY, engine: manifest.engine,
      candidates, inputs, membership: { mode: 'enumerated', sourceSha256: pin }, inputDigest,
      config: { ...manifest.policy, sample: manifest.data, developmentOnly: true, retryOf: FIRST_ATTEMPT.id } }, { requireNew: true });
    let bytes: Buffer;
    let screen: ReturnType<typeof screenBoundaryDevelopment>;
    try {
      screen = screenBoundaryDevelopment(bars, FROM_MS);
      bytes = encode({ schema: REPORT_SCHEMA, campaignId: trial.id, retryOf: FIRST_ATTEMPT.id, evaluationHash: trial.evaluationHash,
        planSha256: pin, candleSha256: CANDLE_SHA, authority: AUTHORITY, screen });
      // Exclusive create works on Windows without hard-link privileges. Only the
      // subsequent registry seal makes these bytes a completed result.
      writeFlushedFile(result, bytes);
    } catch (error) {
      trials.finish(trial.id, { status: 'failed', outcome: 'development-screen-failed', error });
      throw error;
    }
    trials.finish(trial.id, { status: 'completed', outcome: screen.verdict, resultRef: REPORT, resultSha256: sha256Hex(bytes),
      metrics: { candidatesAndControls: candidates.length, candidateCycles: screen.candidateCycles, controlCycles: screen.controlCycles } });
  } finally { trials.close(); }
  return inspect(planPath, pin, candlesPath);
}

function inspect(planPath: string, pin: string, candlesPath: string) {
  const { result, inputDigest } = load(planPath, pin, candlesPath, 'inspect');
  const trials = new ResearchTrials(trialsPath(ROOT), { readonly: true });
  try {
    const trial = trials.get(CAMPAIGN_ID);
    const bytes = read(result, 512 * 1024), resultSha256 = sha256Hex(bytes);
    const report = strictJsonParse(bytes) as { schema: string; campaignId: string; retryOf: string; evaluationHash: string; planSha256: string;
      candleSha256: string; authority: unknown; screen: { verdict: string } };
    if (!trials.verify(trial.id) || trial.owner.entry !== ENTRY || trial.lane !== 'history-walkforward' ||
        trial.identity.inputDigest !== inputDigest || trial.status !== 'completed' || trial.terminal?.resultRef !== REPORT ||
        trial.terminal.resultSha256 !== resultSha256 || trial.terminal.outcome !== report.screen.verdict ||
        report.schema !== REPORT_SCHEMA || report.campaignId !== trial.id || report.retryOf !== FIRST_ATTEMPT.id || report.evaluationHash !== trial.evaluationHash ||
        report.planSha256 !== pin || report.candleSha256 !== CANDLE_SHA || researchJson(report.authority) !== researchJson(AUTHORITY)) {
      throw new Error('Campaign report disagrees with its registry seal');
    }
    return { state: 'verified', campaignId: trial.id, evaluationHash: trial.evaluationHash, resultSha256, result,
      developmentVerdict: report.screen.verdict, authority: AUTHORITY };
  } finally { trials.close(); }
}

if (import.meta.main) {
  const usage = 'Usage: bun scripts/btc-funding-boundary-screen.ts plan | run|inspect <plan.json> <plan-sha256> <klines.json>';
  try {
    const [command, file, pin, data, ...rest] = Bun.argv.slice(2);
    if (command === '--help' && file === undefined) console.log(usage);
    else if (command === 'plan' && file === undefined) process.stdout.write(encode(fundingBoundaryPlan()));
    else if ((command === 'run' || command === 'inspect') && file && pin && data && !rest.length) {
      console.log(JSON.stringify((command === 'run' ? run : inspect)(file, pin, data), null, 2));
    } else throw new Error(usage);
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
