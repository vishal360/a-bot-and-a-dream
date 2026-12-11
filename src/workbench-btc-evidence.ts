/** Read-only Workbench projection of exact, registry-sealed Stage A development results. */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeFlushedFile } from './backup-verification';
import { isIso, strictJsonParse } from './paper-release-manifest';
import { assertSafePath } from './path-safety';
import { researchJson } from './research-lab';
import { ResearchTrials, sha256Hex } from './research-trials';

const ENTRY = 'scripts/btc-stage-a.ts', PLAN = 'plan.json', RESULT = 'development-report.json';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const COSTS = [2, 5, 10];
const MAX_VISIBLE = 20;
const DAY = 86_400_000;
const SUPPORTED_OUTCOMES = ['parked', 'historical-criteria-cleared'];
const AUTHORITY = { historicalEvidenceOnly: true, ordersAuthorized: false, paperAuthorized: false, promotionAuthorized: false };

type StageATrial = ReturnType<ResearchTrials['get']>;
type StageAReference = { planSha256: string; sourceSha256: string; tapeSha256: string; reportSha256: string; outcome: string; sealedAt: string };
const integer = (n: unknown, min: number, max: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
const micros = (value: unknown, signed: boolean): value is string => typeof value === 'string' && /^(?:0|-?[1-9]\d{0,16})$/.test(value) && (signed || value[0] !== '-');
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a sealed Stage A record');
  return value as Record<string, unknown>;
};

function reference(registry: ResearchTrials, trial: StageATrial): StageAReference {
  const ref = (role: string, name: string) => trial.inputs.find(entry => entry.role === role && entry.ref === name)?.sha256 ?? '';
  const terminal = trial.terminal;
  const planSha256 = ref('stage-a-plan', PLAN), sourceSha256 = ref('stage-a-source', 'development-source.json');
  const tapeSha256 = ref('stage-a-tape', 'development-tape.json'), reportSha256 = terminal?.resultSha256 ?? '';
  if (trial.owner.entry !== ENTRY || trial.kind !== 'execution' || trial.lane !== 'history-walkforward' || trial.status !== 'completed' ||
      record(trial.identity.config).phase !== 'development' || terminal?.resultRef !== RESULT || !terminal.outcome ||
      !SUPPORTED_OUTCOMES.includes(terminal.outcome) || !isIso(terminal.recordedAt) ||
      ![planSha256, sourceSha256, tapeSha256, reportSha256].every(pin => SHA.test(pin)) || !registry.verify(trial.id)) {
    throw new Error('A completed registry-sealed Stage A development trial is required');
  }
  return { planSha256, sourceSha256, tapeSha256, reportSha256, outcome: terminal.outcome, sealedAt: terminal.recordedAt };
}

function pinnedFile(directory: string, file: string, pin: string, limit: number) {
  const path = assertSafePath(join(directory, file), directory), stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > limit) throw new Error('Invalid Stage A evidence file');
  const bytes = readFileSync(path);
  if (bytes.length !== stat.size || sha256Hex(bytes) !== pin) throw new Error('Stage A artifact differs from the registry seal');
  return bytes;
}

function scenarioFacts(value: unknown, cost: number, capital: number, minimumBps: number, drawdownBps: number) {
  const row = record(value);
  const { closedCycles, drawdownMicros, excessCashMicros, excessMatchedMicros, passed, failure } = row;
  if (row.cost !== cost || !integer(closedCycles, 0, 50_000) || !micros(drawdownMicros, false) || typeof passed !== 'boolean' ||
      (failure !== null && !['funding-reserve-or-equity-limit', 'size-rounded-to-zero'].includes(failure as string))) throw new Error('Invalid sealed cost scenario');
  if (failure !== null) {
    if (excessCashMicros !== null || excessMatchedMicros !== null || passed) throw new Error('Failed simulation has incompatible metrics');
    return { cost, closedCycles, drawdownMicros: null, excessCashMicros: null, excessMatchedMicros: null, passed, checks: ['simulation-failed'] };
  }
  if (!micros(excessCashMicros, true) || !micros(excessMatchedMicros, true) || !Array.isArray(row.intervals) || row.intervals.length !== (cost === 5 ? 2 : 0)) {
    throw new Error('Incomplete sealed economics');
  }
  const floor = (BigInt(capital) * BigInt(minimumBps) + 9999n) / 10_000n;
  const drawdownLimit = BigInt(capital) * BigInt(drawdownBps) / 10_000n;
  const checks = new Set<string>();
  if (closedCycles < 25) checks.add('insufficient-sample');
  if (BigInt(excessCashMicros) <= floor) checks.add('cash-floor');
  if (BigInt(excessMatchedMicros) <= floor) checks.add('matched-floor');
  if (BigInt(drawdownMicros) > drawdownLimit) checks.add('drawdown-limit');
  for (const observed of row.intervals) {
    const verdict = record(record(observed).verdict).reason;
    if (verdict === 'both-floors-cleared') continue;
    if (typeof verdict !== 'string' || !['insufficient-sample', 'drawdown-limit', 'effect-below-floor', 'interval-overlaps-floor'].includes(verdict)) {
      throw new Error('Unsupported worker result in Stage A evidence');
    }
    checks.add(verdict);
  }
  if (passed && checks.size) throw new Error('Passing projection disagrees with sealed economics');
  if (!passed && !checks.size) checks.add('frozen-gate');
  return { cost, closedCycles, drawdownMicros, excessCashMicros, excessMatchedMicros, passed, checks: [...checks] };
}

function readEvidence(directory: string, trial: StageATrial, ref: StageAReference, replayBytes?: Buffer) {
  const planBytes = pinnedFile(directory, PLAN, ref.planSha256, 128 * 1024), reportBytes = pinnedFile(directory, RESULT, ref.reportSha256, 2 * 1024 * 1024);
  const plan = record(strictJsonParse(planBytes)), result = record(strictJsonParse(reportBytes));
  const policy = record(plan.policy), development = record(plan.development), window = record(development.window);
  // Its scenario verdicts include an extra gate that the fact checks below do not reproduce.
  if (Object.hasOwn(policy, 'maximumBlockExposureDriftBps')) throw new Error('Workbench does not interpret Stage A exposure-drift limits');
  const registeredWindow = record(record(trial.identity.config).stageAWindow);
  const { capitalMicros, minimumExcessBps, maximumDrawdownBps } = policy;
  const { fromMs, toMs } = window;
  const ids = trial.candidates.map(item => item.strategyId);
  if (plan.schema !== 'algory-btc-stage-a-plan-v1' || plan.market !== 'lighter-btc-1' ||
      registeredWindow.market !== plan.market || registeredWindow.phase !== 'development' ||
      registeredWindow.fromMs !== fromMs || registeredWindow.toMs !== toMs ||
      !integer(fromMs, 0, 8.64e15) || !integer(toMs, 0, 8.64e15) || fromMs % DAY || toMs % DAY || !integer((toMs - fromMs) / DAY, 90, 1827) ||
      !integer(capitalMicros, 1_000_000, 100_000_000_000) || !integer(minimumExcessBps, 1, 5000) || !integer(maximumDrawdownBps, 1, 9500) ||
      development.sha256 !== ref.tapeSha256 || development.sourceEvidenceSha256 !== ref.sourceSha256 ||
      researchJson(plan.engine) !== researchJson(trial.identity.engine) ||
      ids.length < 1 || ids.length > 3 || ids.some(id => !/^[a-z0-9-]{2,60}$/.test(id)) || researchJson(plan.family) !== researchJson(ids) ||
      result.schema !== 'algory-btc-stage-a-audit-v1' || result.phase !== 'development' || result.trialId !== trial.id ||
      result.evaluationHash !== trial.evaluationHash || result.planSha256 !== ref.planSha256 || result.tapeSha256 !== ref.tapeSha256 ||
      result.developmentReportSha256 !== null || result.custodyReceiptSha256 !== null || researchJson(result.authority) !== researchJson(AUTHORITY)) {
    throw new Error('Stage A evidence scope differs from the pinned development entry');
  }
  if (replayBytes && !replayBytes.equals(Buffer.from(researchJson(result.evaluation) + '\n'))) {
    throw new Error('Job evaluation bytes differ from the registry-sealed evaluation');
  }
  const evaluation = record(replayBytes ? strictJsonParse(replayBytes) : result.evaluation), rows = evaluation.trials;
  if (!Array.isArray(rows) || rows.length !== ids.length) throw new Error('Sealed evidence omitted a candidate');
  const candidates = rows.map((value, i) => {
    const candidate = record(value);
    if (candidate.rule !== ids[i] || typeof candidate.passed !== 'boolean' || !Array.isArray(candidate.scenarios) || candidate.scenarios.length !== COSTS.length) {
      throw new Error('Unexpected Stage A candidate result');
    }
    const scenarios = COSTS.map((cost, j) => scenarioFacts((candidate.scenarios as unknown[])[j], cost, capitalMicros, minimumExcessBps, maximumDrawdownBps));
    if (candidate.passed !== scenarios.slice(1).every(scenario => scenario.passed)) throw new Error('Candidate outcome differs from its cost scenario verdicts');
    return { rule: ids[i], passed: candidate.passed, scenarios };
  });
  const survivor = evaluation.survivor === null ? null : record(evaluation.survivor).rule;
  if ((ref.outcome === 'parked' && (survivor !== null || candidates.some(row => row.passed))) ||
      (ref.outcome === 'historical-criteria-cleared' && !candidates.some(row => row.passed && row.rule === survivor))) {
    throw new Error('Candidate recommendation differs from the registry outcome');
  }
  return { planBytes, reportBytes, facts: { fromMs, toMs, capitalMicros, minimumExcessBps, maximumDrawdownBps, candidates } };
}

/** One selected trial for a read-only research brief. Files and host metadata stay private. */
export function readSealedWorkbenchBtcDevelopment(root: string, registry: ResearchTrials, trialId: string, replayBytes?: Buffer) {
  if (!UUID.test(trialId)) throw new Error('Valid Stage A trial ID required');
  const trial = registry.get(trialId), ref = reference(registry, trial);
  const directory = assertSafePath(join(root, trialId), root);
  return { trialId, ...ref, facts: readEvidence(directory, trial, ref, replayBytes).facts };
}

/** Publish exact sealed bytes locally. A complete directory becomes visible in one rename. */
export function publishWorkbenchBtcDevelopment(registryPath: string, outputRoot: string, campaignDirectory: string, trialId: string) {
  if (!UUID.test(trialId)) throw new Error('Valid Stage A trial ID required');
  const registry = new ResearchTrials(assertSafePath(resolve(registryPath)), { readonly: true });
  try {
    const trial = registry.get(trialId), ref = reference(registry, trial);
    const { planBytes, reportBytes, facts } = readEvidence(assertSafePath(resolve(campaignDirectory)), trial, ref);
    const root = assertSafePath(resolve(outputRoot));
    const target = assertSafePath(join(root, trialId), root);
    if (existsSync(target)) {
      readEvidence(target, trial, ref);
      return { state: 'already-published', trialId, reportSha256: ref.reportSha256, candidates: facts.candidates.length };
    }
    mkdirSync(root, { recursive: true });
    const staging = mkdtempSync(join(root, '.stage-a-'));
    try {
      writeFlushedFile(join(staging, PLAN), planBytes);
      writeFlushedFile(join(staging, RESULT), reportBytes);
      try { renameSync(staging, target); }
      catch (error) {
        if (!existsSync(target)) throw error;
        readEvidence(target, trial, ref);
        return { state: 'already-published', trialId, reportSha256: ref.reportSha256, candidates: facts.candidates.length };
      }
    } finally {
      if (existsSync(staging)) {
        for (const file of [PLAN, RESULT]) if (existsSync(join(staging, file))) unlinkSync(join(staging, file));
        rmdirSync(staging);
      }
    }
    return { state: 'published', trialId, reportSha256: ref.reportSha256, candidates: facts.candidates.length };
  } finally { registry.close(); }
}

export function readWorkbenchBtcDevelopment(root: string, registry: ResearchTrials | null) {
  let rows: { id: string }[] | undefined;
  try {
    rows = registry?.db.query(`SELECT id FROM trial_groups WHERE lane='history-walkforward' AND status='completed'
      AND json_extract(owner,'$.entry')=? AND json_extract(identity,'$.config.phase')='development'
      AND json_extract(identity,'$.config.stageAWindow.market')='lighter-btc-1' ORDER BY seq DESC LIMIT ?`).all(ENTRY, MAX_VISIBLE + 1) as typeof rows;
  } catch { /* The research evidence view is optional when its ledger is unavailable. */ }
  const entries = (rows ?? []).slice(0, MAX_VISIBLE).map(({ id }) => {
    try {
      if (!registry || !UUID.test(id)) throw new Error('Invalid Stage A trial identity');
      const trial = registry.get(id), ref = reference(registry, trial);
      const directory = assertSafePath(join(root, id), root);
      const label = { trialId: id, sealedAt: ref.sealedAt, outcome: ref.outcome, planSha256: ref.planSha256, reportSha256: ref.reportSha256 };
      if (!existsSync(directory)) return { ...label, status: 'unpublished' as const, facts: null };
      return { ...label, status: 'verified' as const, facts: readEvidence(directory, trial, ref).facts };
    } catch { return { trialId: id, status: 'invalid' as const, facts: null }; }
  });
  return { schema: 'algory-workbench-btc-development-v1' as const, registryAvailable: rows !== undefined,
    hasMore: (rows?.length ?? 0) > MAX_VISIBLE, entries };
}
