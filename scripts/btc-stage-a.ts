/** Explicit, offline Stage A historical screening and single-candidate confirmation. */
import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeFlushedFile } from '../src/backup-verification';
import { BTC_HOURLY_BREAKOUT } from '../src/btc-hourly-breakout';
import { evaluateStageA, stageAConfidenceBps, stageAOpportunityScreen, STAGE_A_MARKETS, validateStageAFamily, validateStageAPolicy, validateStageATape, validateStageAWindow,
  type StageAPolicy, type StageARule, type StageATape } from '../src/btc-stage-a';
import { assertSafePath } from '../src/path-safety';
import { isIso, strictJsonParse } from '../src/paper-release-manifest';
import { researchHash, researchJson } from '../src/research-lab';
import { engineIdentity, ResearchTrials, sha256Hex, trialsPath, type TrialEngine, type TrialInputRef } from '../src/research-trials';

const ROOT = resolve(import.meta.dir, '..');
const ENTRY = 'scripts/btc-stage-a.ts', WORKER = 'research/btc_trial_statistics.py';
const SHA = /^[a-f0-9]{64}$/;
const PRIOR_MEMBER = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[^\x00-\x1f\x7f]{1,120}$/;
const PLAN = 'algory-btc-stage-a-plan-v1', REPORT = 'algory-btc-stage-a-audit-v1';
const LIGHTER_DEVELOPMENT = 'algory-lighter-btc-stage-a-development-source-v1';
export const STAGE_A_QUALIFICATION_SCHEMA = 'algory-btc-stage-a-qualification-v2';
const AUTHORITY = { historicalEvidenceOnly: true, promotionAuthorized: false, paperAuthorized: false, ordersAuthorized: false } as const;
type Phase = 'development' | 'confirmation';
type TapePin = { window: StageATape['window']; sha256: string; sourceEvidenceSha256: string };
type ProspectiveConfirmation = { mode: 'prospective-custody'; window: StageATape['window'] };
type Proposal = { schema: typeof PLAN; market: StageATape['market']; family: StageARule[]; policy: StageAPolicy;
  priorConfigurations?: string[]; priorSelectableConfigurations?: string[];
  /** Earlier count-only previews on the same development tape; never scored, so they add no bootstrap choices. */
  priorCountPreviews?: { planSha256: string; opportunitiesSha256: string }[];
  /** Earlier registered trials of the same or closely related rules on disjoint windows; informational, they add no choices here. */
  relatedTrials?: { trialId: string; planSha256: string; opportunitiesSha256: string; reportSha256: string }[];
  /** Every earlier Lighter development admission with the selectable choices it adds; verified at admission. */
  campaignTrials?: { trialId: string; choices: number }[];
  development: TapePin; confirmation: TapePin | ProspectiveConfirmation };
type Plan = Proposal & { engine: TrialEngine };
type Report = { schema: typeof REPORT; authority: typeof AUTHORITY; phase: Phase; trialId: string; evaluationHash: string;
  planSha256: string; tapeSha256: string; developmentReportSha256: string | null; custodyReceiptSha256: string | null;
  opportunityBlocks?: ReturnType<typeof stageAOpportunityScreen>; evaluation: ReturnType<typeof evaluateStageA> };

const encode = (value: unknown) => Buffer.from(`${researchJson(value)}\n`);
const pathIn = (directory: string, name: string) => assertSafePath(join(directory, name), directory);
const reportName = (phase: Phase) => `${phase}-report.json`;
const keys = (value: unknown, expected: string[]) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));

function read(file: string, limit: number) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error(`Invalid or oversized Stage A file: ${file}`);
  const bytes = readFileSync(file);
  if (stat.size !== bytes.length) throw new Error('Stage A file changed while reading');
  return bytes;
}

function checkPin(bytes: Uint8Array, digest: string, label: string) {
  if (!SHA.test(digest) || sha256Hex(bytes) !== digest) throw new Error(`${label} differs from its retained SHA-256`);
}

function engine() {
  const python = process.env.ALGORY_RESEARCH_PYTHON ?? Bun.which('python');
  if (!python) throw new Error('Set ALGORY_RESEARCH_PYTHON to the local research interpreter');
  const command = 'import sys; from importlib.metadata import version; print(sys.version.split()[0], version("arch"), version("numpy"), version("scipy"), version("pandas"))';
  const versions = Bun.spawnSync([python, '-c', command], { stdout: 'pipe', stderr: 'pipe', timeout: 15_000, maxBuffer: 4096 });
  const dependencies = versions.stdout.toString().trim();
  if (!versions.success || !/^\S+( \S+){4}$/.test(dependencies)) throw new Error('The Stage A statistics interpreter or its dependencies are unavailable');
  return engineIdentity(ROOT, [ENTRY, WORKER], { statisticsDependencies: dependencies, pythonExecutableSha256: sha256Hex(readFileSync(python)) });
}

// Without frozen roles from the earlier screen, count every declared prior as selectable.
function priorChoiceCount(plan: Proposal) {
  return (plan.priorSelectableConfigurations ?? plan.priorConfigurations ?? []).length +
    (plan.campaignTrials ?? []).reduce((sum, trial) => sum + trial.choices, 0);
}

function validateProposal(p: Proposal) {
  if (p.schema !== PLAN || !Object.hasOwn(STAGE_A_MARKETS, p.market)) throw new Error('Invalid Stage A proposal');
  const prior = p.priorConfigurations;
  if (prior !== undefined && (!Array.isArray(prior) || prior.length > 50 ||
      prior.some(member => typeof member !== 'string' || !PRIOR_MEMBER.test(member)) || new Set(prior).size !== prior.length)) {
    throw new Error('Stage A priorConfigurations must be an ordered list of up to 50 unique trialId/configId strings');
  }
  const selectable = p.priorSelectableConfigurations;
  if (selectable !== undefined && (!prior || !Array.isArray(selectable) || selectable.length > prior.length ||
      selectable.some(member => !prior.includes(member)) || new Set(selectable).size !== selectable.length)) {
    throw new Error('Stage A priorSelectableConfigurations must be a unique subset of priorConfigurations');
  }
  const previews = p.priorCountPreviews;
  if (previews !== undefined && (!Array.isArray(previews) || previews.length < 1 || previews.length > 20 ||
      previews.some(look => !keys(look, ['planSha256', 'opportunitiesSha256']) || !SHA.test(look.planSha256) || !SHA.test(look.opportunitiesSha256)) ||
      new Set(previews.map(look => look.planSha256)).size !== previews.length)) {
    throw new Error('Stage A priorCountPreviews must list 1-20 unique plan and opportunity-preview SHA-256 pairs');
  }
  const related = p.relatedTrials;
  if (related !== undefined && (!Array.isArray(related) || related.length < 1 || related.length > 20 ||
      related.some(trial => !keys(trial, ['trialId', 'planSha256', 'opportunitiesSha256', 'reportSha256']) ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(trial.trialId) ||
        ![trial.planSha256, trial.opportunitiesSha256, trial.reportSha256].every(pin => SHA.test(pin))) ||
      new Set(related.map(trial => trial.trialId)).size !== related.length)) {
    throw new Error('Stage A relatedTrials must list 1-20 unique trial IDs with plan, preview and report SHA-256 pins');
  }
  const campaign = p.campaignTrials;
  if (campaign !== undefined && (p.market !== 'lighter-btc-1' || !Array.isArray(campaign) || campaign.length > 50 ||
      campaign.some(trial => !keys(trial, ['trialId', 'choices']) ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(trial.trialId) ||
        !Number.isSafeInteger(trial.choices) || trial.choices < 0 || trial.choices > 50) ||
      new Set(campaign.map(trial => trial.trialId)).size !== campaign.length)) {
    throw new Error('Stage A campaignTrials must list up to 50 unique Lighter trial IDs with whole-number choice counts');
  }
  validateStageAFamily(p.family);
  stageAConfidenceBps(p.family.length, priorChoiceCount(p));
  validateStageAPolicy(p.policy);
  const confirmation = p.confirmation;
  if (!keys(confirmation, ['mode', 'window']) && !keys(confirmation, ['window', 'sha256', 'sourceEvidenceSha256'])) throw new Error('Invalid Stage A confirmation commitment');
  const pinned = 'sha256' in confirmation ? [p.development, confirmation] : [p.development];
  for (const pin of pinned) {
    if (!keys(pin, ['window', 'sha256', 'sourceEvidenceSha256']) || !SHA.test(pin.sha256) || !SHA.test(pin.sourceEvidenceSha256)) {
      throw new Error('Stage A requires independently pinned tape and source evidence bytes for each phase');
    }
    validateStageAWindow(pin.window);
  }
  validateStageAWindow(confirmation.window);
  if (p.development.window.toMs > confirmation.window.fromMs || p.development.window.toMs > Date.now() ||
      ('mode' in confirmation && confirmation.mode !== 'prospective-custody') ||
      ('sha256' in confirmation && (p.development.sha256 === confirmation.sha256 || confirmation.window.toMs > Date.now()))) {
    throw new Error('Stage A requires distinct, ordered development and confirmation windows');
  }
}

const proposalFields = ['schema', 'market', 'family', 'policy', 'development', 'confirmation'];
function validPlanFields(plan: Proposal, frozen: boolean) {
  const fields = [...proposalFields];
  if (frozen) fields.push('engine');
  for (const optional of ['priorConfigurations', 'priorSelectableConfigurations', 'priorCountPreviews', 'relatedTrials', 'campaignTrials']) {
    if (plan && Object.hasOwn(plan, optional)) fields.push(optional);
  }
  return keys(plan, fields);
}
export function freezeStageA(proposalFile: string, directory: string) {
  const p = strictJsonParse(read(assertSafePath(resolve(proposalFile)), 64 * 1024)) as Proposal;
  if (!validPlanFields(p, false)) throw new Error('Invalid Stage A proposal fields');
  validateProposal(p);
  // New Lighter plans must declare the campaign; plans frozen before this rule still load and replay unchanged.
  if (p.market === 'lighter-btc-1' && p.campaignTrials === undefined) {
    throw new Error('A new Lighter Stage A plan must declare campaignTrials (use [] only when no Lighter development trial is registered)');
  }
  if ('mode' in p.confirmation && Date.now() >= p.confirmation.window.fromMs) throw new Error('Prospective Stage A must freeze before the confirmation window starts');
  const root = assertSafePath(resolve(directory));
  const bytes = encode({ ...p, engine: engine() });
  writeFlushedFile(pathIn(root, 'plan.json'), bytes);
  return { planSha256: sha256Hex(bytes), authority: AUTHORITY };
}

function load(directory: string, expected: string) {
  const root = assertSafePath(resolve(directory));
  const bytes = read(pathIn(root, 'plan.json'), 128 * 1024);
  checkPin(bytes, expected, 'Stage A plan');
  const plan = strictJsonParse(bytes) as Plan;
  if (!validPlanFields(plan, true) || !bytes.equals(encode(plan))) throw new Error('Invalid frozen Stage A plan');
  validateProposal(plan);
  const current = () => {
    if (researchJson(engine()) !== researchJson(plan.engine)) throw new Error('Stage A scorer or statistics runtime differs from the frozen plan');
  };
  const idFor = (phase: Phase) => {
    const hex = researchHash({ schema: PLAN, planSha256: expected, phase });
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
  };
  return { root, plan, expected, idFor, current };
}
type Context = ReturnType<typeof load>;

function reportFromRegistry(ctx: Context, registry: ResearchTrials, phase: Phase) {
  const trial = registry.get(ctx.idFor(phase));
  if (trial.owner.entry !== ENTRY || !registry.verify(trial.id) || trial.status !== 'completed' || trial.terminal?.resultRef !== reportName(phase) ||
      trial.inputs.find(input => input.role === 'stage-a-plan')?.sha256 !== ctx.expected) throw new Error(`No completed and sealed Stage A ${phase} report`);
  const bytes = read(pathIn(ctx.root, reportName(phase)), 2 * 1024 * 1024);
  checkPin(bytes, trial.terminal.resultSha256 ?? '', 'Stage A report');
  const report = strictJsonParse(bytes) as Report;
  if (report.schema !== REPORT || report.trialId !== trial.id || report.evaluationHash !== trial.evaluationHash || report.phase !== phase ||
      report.planSha256 !== ctx.expected || report.tapeSha256 !== trial.inputs.find(input => input.role === 'stage-a-tape')?.sha256 ||
      researchJson(report.authority) !== researchJson(AUTHORITY)) throw new Error('Stage A report does not match the registry');
  return { report, bytes, trial, sha256: sha256Hex(bytes) };
}

function evidence(ctx: Context, registry: ResearchTrials, phase: Phase, custodyPin?: string) {
  if (phase === 'development') return { pin: ctx.plan.development, selection: undefined, developmentReportSha256: null, custodyReceiptSha256: null };
  const development = reportFromRegistry(ctx, registry, 'development');
  const selection = development.report.evaluation.survivor;
  if (!selection) throw new Error('No Stage A development survivor. Keep confirmation sealed');
  const confirmation = ctx.plan.confirmation;
  const prospective = 'mode' in confirmation;
  if (prospective && (Date.parse(development.trial.terminal!.recordedAt) >= confirmation.window.fromMs || Date.now() < confirmation.window.toMs)) {
    throw new Error('Prospective confirmation needs a sealed development selection before start and a complete confirmation window');
  }
  const bytes = read(pathIn(ctx.root, 'confirmation-custody.json'), 16 * 1024);
  checkPin(bytes, custodyPin ?? '', 'Independent confirmation custody receipt');
  const receipt = strictJsonParse(bytes) as Record<string, unknown>;
  const fields = ['schema', 'planSha256', 'tapeSha256', 'developmentReportSha256', 'reviewedBy', 'priorAccessVerified'];
  if (!keys(receipt, prospective ? [...fields, 'sourceEvidenceSha256', 'window', 'reviewedAt'] : fields) ||
      receipt.schema !== (prospective ? 'algory-btc-stage-a-custody-v2' : 'algory-btc-stage-a-custody-v1') || receipt.planSha256 !== ctx.expected ||
      receipt.developmentReportSha256 !== development.sha256 || receipt.priorAccessVerified !== true ||
      typeof receipt.reviewedBy !== 'string' || !receipt.reviewedBy.trim() || receipt.reviewedBy.length > 120) throw new Error('Invalid Stage A confirmation custody receipt');
  let pin: TapePin;
  if (prospective) {
    if (typeof receipt.tapeSha256 !== 'string' || !SHA.test(receipt.tapeSha256) || receipt.tapeSha256 === ctx.plan.development.sha256 ||
        typeof receipt.sourceEvidenceSha256 !== 'string' || !SHA.test(receipt.sourceEvidenceSha256) ||
        !isIso(receipt.reviewedAt) || Date.parse(receipt.reviewedAt) < confirmation.window.toMs || Date.parse(receipt.reviewedAt) > Date.now() ||
        researchJson(receipt.window) !== researchJson(confirmation.window)) throw new Error('Prospective Stage A custody must pin the exact reserved tape and source');
    pin = { window: confirmation.window, sha256: receipt.tapeSha256, sourceEvidenceSha256: receipt.sourceEvidenceSha256 };
  } else {
    if (receipt.tapeSha256 !== confirmation.sha256) throw new Error('Invalid Stage A confirmation tape pin');
    pin = confirmation;
  }
  return { pin, selection, developmentReportSha256: development.sha256, custodyReceiptSha256: sha256Hex(bytes) };
}
type Evidence = ReturnType<typeof evidence>;

function phaseSource(root: string, phase: Phase, tapeSha256: string, sourceSha256: string) {
  const source = read(pathIn(root, `${phase}-source.json`), 2 * 1024 * 1024);
  checkPin(source, sourceSha256, 'Stage A source evidence');
  const manifest = strictJsonParse(source) as { schema?: string; scope?: string; tapeSha256?: string;
    coverageReceiptSha256?: unknown; confirmationRead?: boolean; accountSettlementVerified?: boolean } | null;
  if (manifest?.schema === LIGHTER_DEVELOPMENT && (phase !== 'development' || manifest.scope !== 'historical-development-only' ||
      manifest.tapeSha256 !== tapeSha256 || manifest.confirmationRead !== false || manifest.accountSettlementVerified !== false)) {
    throw new Error('The public Lighter development source is restricted to its exact development tape');
  }
  return manifest;
}

function phaseTape(root: string, phase: Phase, tapeSha256: string) {
  const bytes = read(pathIn(root, `${phase}-tape.json`), 24 * 1024 * 1024);
  checkPin(bytes, tapeSha256, 'Stage A tape');
  return strictJsonParse(bytes) as StageATape;
}

export function checkLighterStageADevelopment(directory: string, tapeSha256: string, sourceSha256: string) {
  const root = assertSafePath(resolve(directory));
  const manifest = phaseSource(root, 'development', tapeSha256, sourceSha256);
  if (manifest?.schema !== LIGHTER_DEVELOPMENT) throw new Error('Expected a pinned Lighter development source manifest');
  const tape = validateStageATape(phaseTape(root, 'development', tapeSha256));
  if (tape.market !== 'lighter-btc-1') throw new Error('Expected Lighter BTC market 1');
  return { state: 'verified-development-tape', ...tape, tapeSha256, sourceSha256, authority: AUTHORITY };
}

function rebuild(ctx: Context, trial: { id: string; evaluationHash: string }, phase: Phase, proof: Evidence): Report {
  const { pin } = proof;
  phaseSource(ctx.root, phase, pin.sha256, pin.sourceEvidenceSha256);
  const tape = phaseTape(ctx.root, phase, pin.sha256);
  if (!tape || tape.market !== ctx.plan.market || researchJson(tape.window) !== researchJson(pin.window)) throw new Error('Stage A tape differs from the frozen scope');
  const evaluation = evaluateStageA(tape, ctx.plan.family, ctx.plan.policy, proof.selection, priorChoiceCount(ctx.plan));
  ctx.current();
  return { schema: REPORT, authority: AUTHORITY, phase, trialId: trial.id, evaluationHash: trial.evaluationHash, planSha256: ctx.expected,
    tapeSha256: pin.sha256, developmentReportSha256: proof.developmentReportSha256, custodyReceiptSha256: proof.custodyReceiptSha256,
    ...(phase === 'development' && 'mode' in ctx.plan.confirmation ? { opportunityBlocks: stageAOpportunityScreen(tape, ctx.plan.family) } : {}), evaluation };
}

export function previewStageAOpportunities(directory: string, expected: string) {
  const ctx = load(directory, expected);
  ctx.current();
  const pin = ctx.plan.development;
  phaseSource(ctx.root, 'development', pin.sha256, pin.sourceEvidenceSha256);
  const tape = phaseTape(ctx.root, 'development', pin.sha256);
  if (tape.market !== ctx.plan.market || researchJson(tape.window) !== researchJson(pin.window)) throw new Error('Stage A opportunity tape differs from its frozen scope');
  return { state: 'development-opportunities', planSha256: ctx.expected, blocks: stageAOpportunityScreen(tape, ctx.plan.family), authority: AUTHORITY };
}

export function runStageA(directory: string, expected: string, phase: Phase, registryPath: string, custodyPin?: string) {
  const ctx = load(directory, expected);
  ctx.current();
  const registry = new ResearchTrials(assertSafePath(resolve(registryPath)));
  try {
    const proof = evidence(ctx, registry, phase, custodyPin);
    const { pin } = proof;
    // Refuse development-only provenance before reserving a protected period. The tape itself stays sealed until admission.
    const inputs = phaseInputs(ctx, phase, proof);
    const output = pathIn(ctx.root, reportName(phase));
    if (existsSync(output)) throw new Error('Stage A report already exists');
    const probe = pathIn(ctx.root, `.stage-a-write-probe-${crypto.randomUUID()}`);
    writeFlushedFile(probe, '');
    unlinkSync(probe);
    const ids = proof.selection ? [proof.selection.rule] : ctx.plan.family;
    // No protected tape bytes have been read when the registry commits the one-use admission.
    const trial = registry.admitBtcStageA({ id: ctx.idFor(phase), lane: 'history-walkforward', entry: ENTRY, engine: ctx.plan.engine,
      candidates: ids.map(strategyId => ({ strategyId, params: {}, artifactHash: researchHash({ strategyId, engine: ctx.plan.engine.hash }) })),
      config: phaseConfig(ctx, phase, proof), inputDigest: researchHash(inputs), inputs,
      membership: { mode: proof.selection ? 'single' : 'enumerated', sourceSha256: expected } }, { ...pin.window, market: ctx.plan.market, phase });
    let bytes: Buffer, verdict: string;
    try {
      const report = rebuild(ctx, trial, phase, proof);
      verdict = report.evaluation.survivor ? 'historical-criteria-cleared' : 'parked';
      bytes = encode(report);
      writeFlushedFile(output, bytes);
    } catch (error) {
      registry.finish(trial.id, { status: 'failed', outcome: 'stage-a-evaluation-or-publication-failed', error });
      throw error;
    }
    registry.finish(trial.id, { status: 'completed', outcome: verdict, resultRef: reportName(phase), resultSha256: sha256Hex(bytes) });
    return { trialId: trial.id, outcome: verdict, resultSha256: sha256Hex(bytes), authority: AUTHORITY };
  } finally { registry.close(); }
}

function phaseConfig(ctx: Context, phase: Phase, proof: Evidence) {
  return { phase, exposureBps: proof.selection?.exposureBps ?? null,
    ...(phase === 'development' && ctx.plan.priorConfigurations !== undefined ? { priorConfigurations: ctx.plan.priorConfigurations } : {}),
    ...(phase === 'development' && ctx.plan.priorSelectableConfigurations !== undefined
      ? { priorSelectableConfigurations: ctx.plan.priorSelectableConfigurations } : {}),
    ...(phase === 'development' && ctx.plan.priorCountPreviews !== undefined ? { priorCountPreviews: ctx.plan.priorCountPreviews } : {}),
    ...(phase === 'development' && ctx.plan.relatedTrials !== undefined ? { relatedTrials: ctx.plan.relatedTrials } : {}),
    ...(phase === 'development' && ctx.plan.campaignTrials !== undefined ? { campaignTrials: ctx.plan.campaignTrials } : {}),
    ...(phase === 'development' && 'mode' in ctx.plan.confirmation ? { confirmationReservation: ctx.plan.confirmation.window } : {}) };
}

function phaseInputs(ctx: Context, phase: Phase, proof: Evidence, coverage: 'optional' | 'required' | 'absent' = 'optional'): TrialInputRef[] {
  const { pin } = proof;
  const manifest = phaseSource(ctx.root, phase, pin.sha256, pin.sourceEvidenceSha256);
  const inputs: TrialInputRef[] = [{ role: 'stage-a-plan', ref: 'plan.json', sha256: ctx.expected },
    { role: 'stage-a-tape', ref: `${phase}-tape.json`, sha256: pin.sha256 },
    { role: 'stage-a-source', ref: `${phase}-source.json`, sha256: pin.sourceEvidenceSha256 }];
  if (coverage !== 'absent' && manifest?.schema === LIGHTER_DEVELOPMENT && manifest.coverageReceiptSha256 !== undefined) {
    const file = pathIn(ctx.root, 'development-coverage.json');
    if (coverage === 'required' || existsSync(file)) {
      const bytes = read(file, 64 * 1024);
      if (typeof manifest.coverageReceiptSha256 !== 'string') throw new Error('Invalid development coverage receipt pin');
      checkPin(bytes, manifest.coverageReceiptSha256, 'Stage A development coverage receipt');
      const coverage = strictJsonParse(bytes) as { schema?: string; marketId?: number; symbol?: string; window?: unknown;
        candles?: { sha256?: string; sourceManifestSha256?: string; count?: number } } | null;
      const candles = coverage?.candles;
      if (ctx.plan.market !== 'lighter-btc-1' || coverage?.schema !== 'algory-btc-public-development-funding-coverage-v1' ||
          coverage.marketId !== 1 || coverage.symbol !== 'BTC' || researchJson(coverage.window) !== researchJson(pin.window) ||
          typeof candles?.sha256 !== 'string' || !SHA.test(candles.sha256) ||
          typeof candles.sourceManifestSha256 !== 'string' || !SHA.test(candles.sourceManifestSha256) ||
          candles.count !== (pin.window.toMs - pin.window.fromMs) / 300_000) throw new Error('Invalid Stage A development candle coverage');
      inputs.push({ role: 'lighter-candles', ref: 'klines.json', sha256: candles.sha256, count: candles.count },
        { role: 'lighter-candle-manifest', ref: 'manifest.json', sha256: candles.sourceManifestSha256 });
    }
  }
  if (proof.developmentReportSha256 && proof.custodyReceiptSha256) inputs.push(
    { role: 'development-report', ref: reportName('development'), sha256: proof.developmentReportSha256 },
    { role: 'custody', ref: 'confirmation-custody.json', sha256: proof.custodyReceiptSha256 });
  return inputs;
}

function replaySealed(ctx: Context, registry: ResearchTrials, phase: Phase) {
  const sealed = reportFromRegistry(ctx, registry, phase);
  const { trial } = sealed;
  const proof = evidence(ctx, registry, phase, trial.inputs.find(input => input.role === 'custody')?.sha256);
  const rules = proof.selection ? [proof.selection.rule] : ctx.plan.family;
  // Replay the registered census, independent of optional files added after admission.
  const hasCandleInput = trial.inputs.some(row => row.role === 'lighter-candles' || row.role === 'lighter-candle-manifest');
  const inputs = phaseInputs(ctx, phase, proof, hasCandleInput ? 'required' : 'absent');
  const expectedRows = inputs.map((input, ordinal) => ({ ...input, ordinal, bytes: input.bytes ?? null, count: input.count ?? null }));
  const config = { ...phaseConfig(ctx, phase, proof), stageAWindow: { ...proof.pin.window, market: ctx.plan.market, phase } };
  const membership = { mode: proof.selection ? 'single' : 'enumerated', sourceSha256: ctx.expected };
  if (trial.lane !== 'history-walkforward' || trial.kind !== 'execution' || researchJson(trial.inputs) !== researchJson(expectedRows) ||
      trial.identity.inputDigest !== researchHash(inputs) || researchJson(trial.identity.membership) !== researchJson(membership) ||
      researchJson(trial.identity.config) !== researchJson(config) || researchJson(trial.identity.engine) !== researchJson(ctx.plan.engine) ||
      trial.candidates.length !== rules.length ||
      trial.candidates.some((row, index) => row.strategyId !== rules[index] || Object.keys(row.params).length !== 0 ||
        row.artifactHash !== researchHash({ strategyId: rules[index], engine: ctx.plan.engine.hash }))) {
    throw new Error('Stage A trial membership, source pins or engine differs from the frozen phase');
  }
  ctx.current();
  if (!sealed.bytes.equals(encode(rebuild(ctx, trial, phase, proof)))) throw new Error('Stage A independent replay disagrees with the sealed result');
  return sealed;
}

/** Read-only rederivation is permitted only for an already scored and sealed result. */
export function inspectStageA(directory: string, expected: string, phase: Phase, registryPath: string) {
  const ctx = load(directory, expected);
  const registry = new ResearchTrials(assertSafePath(resolve(registryPath)), { readonly: true });
  try {
    const sealed = replaySealed(ctx, registry, phase);
    return { state: 'reproduced', trialId: sealed.trial.id, resultSha256: sealed.sha256,
      outcome: sealed.trial.terminal?.outcome, authority: AUTHORITY };
  } finally { registry.close(); }
}

/** An unsigned descriptor of the exact audited confirmation, derived from the same registry used by Stage B. */
export function qualifyStageA(directory: string, expected: string, registryPath: string) {
  const ctx = load(directory, expected);
  const registry = new ResearchTrials(assertSafePath(resolve(registryPath)), { readonly: true });
  try {
    const result = reportFromRegistry(ctx, registry, 'confirmation');
    if (result.trial.terminal?.outcome !== 'historical-criteria-cleared' || !result.report.evaluation.survivor) {
      throw new Error('No qualifying Stage A confirmation');
    }
    const development = replaySealed(ctx, registry, 'development');
    const confirmation = replaySealed(ctx, registry, 'confirmation');
    const selection = confirmation.report.evaluation.survivor;
    const candidate = confirmation.report.evaluation.trials.find(trial => trial.rule === selection?.rule);
    const baseline = candidate?.scenarios.find(scenario => scenario.cost === 5);
    const ruleSha256 = ctx.plan.engine.sources.find(source => source.file === 'src/btc-hourly-breakout.ts')?.sha256;
    if (selection?.rule !== BTC_HOURLY_BREAKOUT.id || !ruleSha256 || !baseline?.passed || !candidate?.passed) {
      throw new Error('The verified Stage A candidate has no matching Stage B rule');
    }
    const developmentSealedAt = development.trial.terminal!.recordedAt, confirmationSealedAt = confirmation.trial.terminal!.recordedAt;
    if (development.trial.terminal?.outcome !== 'historical-criteria-cleared' || development.trial.seq >= confirmation.trial.seq ||
        developmentSealedAt > confirmation.trial.admittedAt || confirmationSealedAt < confirmation.trial.admittedAt ||
        Date.parse(confirmation.trial.admittedAt) < ctx.plan.confirmation.window.toMs ||
        researchJson(development.report.evaluation.survivor) !== researchJson(selection)) {
      throw new Error('Stage A development and confirmation seals do not establish selection chronology');
    }
    const qualification = { schema: STAGE_A_QUALIFICATION_SCHEMA, planSha256: expected, historicalMarket: ctx.plan.market,
      developmentTrialId: development.trial.id, developmentResultSha256: development.sha256,
      confirmationTrialId: confirmation.trial.id, confirmationResultSha256: confirmation.sha256, confirmationSealedAt,
      confirmationWindow: ctx.plan.confirmation.window, custodyReceiptSha256: confirmation.report.custodyReceiptSha256,
      ruleId: selection.rule, ruleSha256, oneWayCostBps: baseline.cost, closedCycles: baseline.closedCycles,
      excessCashMicros: baseline.excessCashMicros, excessMatchedMicros: baseline.excessMatchedMicros } as const;
    const bytes = encode(qualification);
    return { qualification, bytes, sha256: sha256Hex(bytes) };
  } finally { registry.close(); }
}

if (import.meta.main) {
  const usage = 'Usage: btc-stage-a.ts check-development <dir> <tape-sha> <source-sha> | freeze <proposal.json> <existing-dir> | opportunities <dir> <plan-sha> | develop <dir> <plan-sha> | confirm <dir> <plan-sha> <custody-sha> CONFIRM-ONCE | inspect <dir> <plan-sha> development|confirmation | qualify <dir> <plan-sha> <new-qualification.json>';
  try {
    const args = Bun.argv.slice(2);
    const [action, directory, pin, extra, acknowledgement] = args;
    const db = () => trialsPath(ROOT);
    if (action === '--help' && args.length === 1) console.log(usage);
    else {
      let result;
      if (action === 'check-development' && args.length === 4) result = checkLighterStageADevelopment(directory, pin, extra);
      else if (action === 'freeze' && args.length === 3) result = freezeStageA(directory, pin);
      else if (action === 'opportunities' && args.length === 3) result = previewStageAOpportunities(directory, pin);
      else if (action === 'develop' && args.length === 3) result = runStageA(directory, pin, 'development', db());
      else if (action === 'confirm' && args.length === 5 && acknowledgement === 'CONFIRM-ONCE') result = runStageA(directory, pin, 'confirmation', db(), extra);
      else if (action === 'inspect' && args.length === 4 && (extra === 'development' || extra === 'confirmation')) result = inspectStageA(directory, pin, extra, db());
      else if (action === 'qualify' && args.length === 4) {
        const { qualification, bytes, sha256 } = qualifyStageA(directory, pin, db());
        const output = assertSafePath(resolve(extra));
        writeFlushedFile(output, bytes);
        result = { qualification, sha256, output, authority: AUTHORITY };
      }
      else throw new Error(usage);
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
