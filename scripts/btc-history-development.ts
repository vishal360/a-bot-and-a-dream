/** Freeze and consume the fixed, price-only historical development campaign. */
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEVELOPMENT_HOURS, DEVELOPMENT_POLICY, DEVELOPMENT_WINDOW, prepareDevelopmentData,
  scoreDevelopment, validateDevelopmentData, type DevelopmentData } from '../src/btc-history-development';
import { writeFlushedFile } from '../src/backup-verification';
import { assertSafePath } from '../src/path-safety';
import { researchHash, researchJson } from '../src/research-lab';
import { engineIdentity, ResearchTrials, sha256Hex, trialsPath, type TrialEngine, type TrialInputRef } from '../src/research-trials';
import { defaultQualiaHistoryBundle, QUALIA_HISTORY_MANIFEST_SHA256, readVerifiedQualiaHistory } from './btc-history-screen';

const ROOT = resolve(import.meta.dir, '..');
const ENTRY = 'scripts/btc-history-development.ts';
// One registry claim for these historical data and this policy, even if a plan is copied.
const CAMPAIGN_ID = '11dd5e42-fc2e-4eee-a1ee-4fe11dff9bb5';
const DATA_FILE = 'development-inputs.json', PLAN_FILE = 'plan.json', RESULT_FILE = 'report.json';
const PLAN_SCHEMA = 'algory-btc-history-development-plan-v1';
const RESULT_SCHEMA = 'algory-btc-history-development-report-v1';
const OUTCOME = 'historical-price-only-development';
const sha256 = /^[a-f0-9]{64}$/;
const AUTHORITY = { validationScored: false, fundingIncluded: false, promotionAuthorized: false, paperAuthorized: false, ordersAuthorized: false } as const;
const encode = (value: unknown) => Buffer.from(`${researchJson(value)}\n`);

function file(directory: string, name: string) {
  return assertSafePath(join(directory, name), directory);
}

function read(directory: string, name: string, limit: number) {
  const path = file(directory, name), stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error(`Invalid or oversized ${name}`);
  const bytes = readFileSync(path);
  if (bytes.length !== stat.size) throw new Error(`${name} changed during read`);
  return bytes;
}

function publish(directory: string, name: string, bytes: Buffer) {
  const path = file(directory, name), temp = file(directory, `.${name}-${crypto.randomUUID()}.tmp`);
  writeFlushedFile(temp, bytes);
  try { linkSync(temp, path); }
  finally { unlinkSync(temp); }
}

function planFor(inputs: Buffer, engine: TrialEngine) {
  return {
    schema: PLAN_SCHEMA, campaignId: CAMPAIGN_ID, sourceManifestSha256: QUALIA_HISTORY_MANIFEST_SHA256,
    sample: { ...DEVELOPMENT_WINDOW, hours: DEVELOPMENT_HOURS }, policy: DEVELOPMENT_POLICY, authority: AUTHORITY,
    input: { file: DATA_FILE, bytes: inputs.length, sha256: sha256Hex(inputs) }, engine,
  } as const;
}

export function freezeDevelopment(directory: string, bundle = defaultQualiaHistoryBundle) {
  const root = assertSafePath(resolve(directory));
  const { bars, positionsCsv, developmentPlacebosCsv } = readVerifiedQualiaHistory(assertSafePath(resolve(bundle)));
  const data = encode(prepareDevelopmentData(bars, positionsCsv, developmentPlacebosCsv));
  const plan = encode(planFor(data, engineIdentity(ROOT, [ENTRY])));
  mkdirSync(root); // Must be a new directory. A partial freeze never has a plan to run.
  publish(root, DATA_FILE, data);
  publish(root, PLAN_FILE, plan);
  return { state: 'frozen', campaignId: CAMPAIGN_ID, directory: root, planSha256: sha256Hex(plan), inputSha256: sha256Hex(data), hours: DEVELOPMENT_HOURS };
}

function loadDevelopment(directory: string, expectedPlanSha256: string) {
  if (!sha256.test(expectedPlanSha256)) throw new Error('An independently retained plan SHA-256 is required');
  const root = assertSafePath(resolve(directory));
  const planBytes = read(root, PLAN_FILE, 128 * 1024);
  if (sha256Hex(planBytes) !== expectedPlanSha256) throw new Error('Development plan digest mismatch');
  const claimed = JSON.parse(planBytes.toString('utf8')) as ReturnType<typeof planFor>;
  const dataBytes = read(root, DATA_FILE, 8 * 1024 * 1024);
  if (!claimed.engine || !sha256.test(claimed.engine.hash)) throw new Error('Missing frozen development engine');
  const { hash, ...engineBody } = claimed.engine;
  const plan = planFor(dataBytes, claimed.engine);
  if (researchHash(engineBody) !== hash || !planBytes.equals(encode(plan))) {
    throw new Error('Development inputs or policy differ from the frozen plan');
  }
  const data = JSON.parse(dataBytes.toString('utf8')) as DevelopmentData;
  if (!dataBytes.equals(encode(data))) throw new Error('Development inputs are not canonical');
  validateDevelopmentData(data);
  const inputs: TrialInputRef[] = [
    { role: 'development-plan', ref: PLAN_FILE, sha256: expectedPlanSha256, bytes: planBytes.length },
    { role: 'development-series', ref: DATA_FILE, sha256: plan.input.sha256, bytes: dataBytes.length, count: DEVELOPMENT_HOURS },
    { role: 'qualia-source-manifest', ref: 'scoring-admission-manifest.json', sha256: plan.sourceManifestSha256 },
  ];
  const candidates = DEVELOPMENT_POLICY.rules.flatMap(rule => DEVELOPMENT_POLICY.costsBpsOneWay.map(costBps => ({
    strategyId: rule, params: { costBps }, artifactHash: researchHash({ rule, positions: data.schedules[rule], engine: plan.engine.hash }),
  })));
  return { root, plan, data, inputs, candidates };
}

export function runDevelopment(directory: string, expectedPlanSha256: string) {
  const { root, plan, data, inputs, candidates } = loadDevelopment(directory, expectedPlanSha256);
  if (engineIdentity(ROOT, [ENTRY]).hash !== plan.engine.hash) throw new Error('Current scorer or runtime differs from the frozen engine');
  if (existsSync(file(root, RESULT_FILE))) throw new Error('Development report already exists');
  const trials = new ResearchTrials(trialsPath(ROOT));
  try {
    const trial = trials.admit({
      id: CAMPAIGN_ID, lane: 'history-walkforward', entry: ENTRY, engine: plan.engine,
      candidates, inputs, membership: { mode: 'enumerated', sourceSha256: expectedPlanSha256 },
      config: { ...plan.policy, sample: plan.sample },
      inputDigest: researchHash({ inputs, policy: plan.policy, sample: plan.sample }),
    }, { requireNew: true });
    try {
      const report = encode({
        schema: RESULT_SCHEMA, authority: plan.authority, campaignId: trial.id, evaluationHash: trial.evaluationHash,
        planSha256: expectedPlanSha256, inputSha256: plan.input.sha256, sample: plan.sample,
        policy: plan.policy, scenarios: scoreDevelopment(data),
      });
      publish(root, RESULT_FILE, report);
      trials.finish(trial.id, { status: 'completed', outcome: OUTCOME, resultRef: RESULT_FILE,
        resultSha256: sha256Hex(report), metrics: { evaluatedCandidateScenarios: candidates.length, historyHours: DEVELOPMENT_HOURS } });
    } catch (error) {
      trials.finish(trial.id, { status: 'failed', outcome: OUTCOME, error });
      throw error;
    }
  } finally { trials.close(); }
  return inspectDevelopment(directory, expectedPlanSha256);
}

export function inspectDevelopment(directory: string, expectedPlanSha256: string) {
  const { root, plan, inputs, candidates } = loadDevelopment(directory, expectedPlanSha256);
  const trials = new ResearchTrials(trialsPath(ROOT), { readonly: true });
  try {
    const trial = trials.get(CAMPAIGN_ID);
    if (!trials.verify(trial.id) || trial.owner.entry !== ENTRY || trial.lane !== 'history-walkforward' ||
        trial.identity.inputDigest !== researchHash({ inputs, policy: plan.policy, sample: plan.sample }) ||
        trial.status !== 'completed' || trial.terminal?.outcome !== OUTCOME || trial.terminal.resultRef !== RESULT_FILE ||
        trial.candidateCount !== candidates.length) throw new Error('No consistent sealed historical development trial');
    const bytes = read(root, RESULT_FILE, 256 * 1024);
    const resultSha256 = sha256Hex(bytes);
    if (resultSha256 !== trial.terminal.resultSha256) throw new Error('Development report differs from its registry seal');
    const report = JSON.parse(bytes.toString('utf8'));
    if (report.schema !== RESULT_SCHEMA || report.campaignId !== trial.id || report.evaluationHash !== trial.evaluationHash ||
        report.planSha256 !== expectedPlanSha256 || report.inputSha256 !== plan.input.sha256 ||
        researchJson(report.authority) !== researchJson(AUTHORITY) || researchJson(report.sample) !== researchJson(plan.sample) ||
        researchJson(report.policy) !== researchJson(plan.policy)) throw new Error('Development report identity mismatch');
    return { state: 'verified', campaignId: trial.id, evaluationHash: trial.evaluationHash,
      planSha256: expectedPlanSha256, resultSha256, report: file(root, RESULT_FILE), authority: plan.authority };
  } finally { trials.close(); }
}

if (import.meta.main) {
  const usage = 'Usage: bun scripts/btc-history-development.ts freeze <new-directory> [bundle-folder] | run|inspect <directory> <plan-sha256>';
  try {
    const [action, directory, arg, ...rest] = Bun.argv.slice(2);
    if (action === '--help' && !directory) console.log(usage);
    else {
      if (!directory || rest.length || directory.startsWith('--')) throw new Error(usage);
      const result = action === 'freeze' ? freezeDevelopment(directory, arg) :
        action === 'run' && arg ? runDevelopment(directory, arg) :
        action === 'inspect' && arg ? inspectDevelopment(directory, arg) : null;
      if (!result) throw new Error(usage);
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
