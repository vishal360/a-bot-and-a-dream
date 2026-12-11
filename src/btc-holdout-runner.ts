/** Production one-use BTC research admission. Reports never authorize paper or live trading. */
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { materialChecks } from '../scripts/research-holdouts';
import { assertSafePath, writeFlushedFile } from './backup-verification';
import { canonicalEvaluatorJson } from './btc-execution-evaluator';
import { evaluateFrozenBtcTrial } from './btc-frozen-evaluation';
import { btcHoldoutReviewBytes, verifyBtcCandidateReview, verifyBtcHoldoutReview, verifyBtcSettlementEvidence, type BtcCandidateReview,
  type BtcSettlementEvidence, type SignedBtcReview } from './btc-holdout-qualification';
import { describeBtcInputLineage, verifyBtcInputLineage } from './btc-input-lineage';
import { runBtcStatisticsWorker } from './btc-statistics-worker';
import { verifyPublicFundingBundle } from './lighter-funding-bundle';
import { isIso, strictJsonParse } from './paper-release-manifest';
import { BTC_PRODUCTION_HOLDOUT_ENTRY, parseUtcWindow } from './research-holdouts';
import { engineIdentity, ResearchTrials, sha256Hex, type StageARegistryProof, type TrialTerminalStatus } from './research-trials';

export const BTC_HOLDOUT_ENTRY = BTC_PRODUCTION_HOLDOUT_ENTRY;
const SCHEMA = 'algory-btc-holdout-result-v1';
const AUTHORITY = Object.freeze({ researchOnly: true, promotionAuthorized: false, paperAuthorized: false, ordersAuthorized: false });
const MAX_RESULT_BYTES = 16 * 1024 * 1024;
type Evaluation = ReturnType<typeof evaluateFrozenBtcTrial>;
type Report = { schema: typeof SCHEMA; authority: typeof AUTHORITY; registrationId: string; trialId: string;
  protocolSha256: string; evaluationHash: string; lineageSha256: string; qualificationSha256: string; stageA?: StageARegistryProof; evaluation: Evaluation };
type LineageSources = Parameters<typeof verifyBtcInputLineage>[0];
type RunSources = [Omit<LineageSources[0], 'currentEngine' | 'now'>, LineageSources[1], LineageSources[2], LineageSources[3], LineageSources[4]?];
export type BtcHoldoutRunInput = {
  repositoryRoot: string; registryPath: string; outputDirectory: string; registrationId: string;
  sources: RunSources; retained: Parameters<typeof verifyBtcInputLineage>[2];
  settlement: BtcSettlementEvidence; candidate: BtcCandidateReview; review: SignedBtcReview;
};
export type BtcHoldoutDraftInput = Omit<BtcHoldoutRunInput, 'retained' | 'review' | 'outputDirectory'>;
const statuses = { void: 'failed', unresolved: 'failed', 'not-promoted': 'completed', inconclusive: 'inconclusive',
  'passed-criteria': 'completed' } as const satisfies Record<Evaluation['combined']['verdict'], TrialTerminalStatus>;

function open<T>(path: string, readonly: boolean, fn: (registry: ResearchTrials) => T) {
  const registry = new ResearchTrials(assertSafePath(resolve(path)), { readonly });
  try { return fn(registry); }
  finally { registry.close(); }
}

function statisticsReady() {
  const response = runBtcStatisticsWorker({ schema: 'algory-btc-trial-statistics-v1', periodMs: 3_600_000,
    capitalMicros: 1_000_000, closedRoundTrips: 1,
    bootstrap: { confidenceBps: 9500, meanBlockPeriods: 2, replications: 200, seed: 1, minimumPeriods: 3, minimumTrades: 1 },
    points: Array.from({ length: 9 }, (_, i) => ({ timeMs: i * 3_600_000, candidateMicros: 1_000_000 + i * i,
      flatMicros: 1_000_000, fundedHoldMicros: 1_000_000 + i })),
  });
  if (response.status !== 'estimated') throw new Error('The real BTC statistics worker did not pass its offline readiness check');
}

function reviewedContext(input: BtcHoldoutDraftInput) {
  const root = assertSafePath(resolve(input.repositoryRoot)), registryPath = assertSafePath(resolve(input.registryPath));
  const { registration, state } = open(registryPath, true, trials => trials.holdout(input.registrationId));
  if (state !== 'available-once') throw new Error('BTC holdout is outside its available-once state');
  const { protocol } = registration;
  if (!protocol.btcEvaluatorPlanSha256 || protocol.costs.feeTier !== 'standard' || !protocol.engine.entries.includes(BTC_HOLDOUT_ENTRY) ||
      protocol.gates['evaluation-runner'].status !== 'satisfied' || !protocol.gates['evaluation-runner'].evidence.some(e => e.ref === BTC_HOLDOUT_ENTRY)) {
    throw new Error('BTC holdout must freeze the production runner and Standard IOC plan');
  }
  const engine = engineIdentity(root, protocol.engine.entries);
  if (engine.hash !== registration.engineSha256) throw new Error('Current BTC engine differs from the frozen registration');
  const semantics = protocol.gates['funding-semantics'];
  const settlementSha256 = sha256Hex(input.settlement.manifest);
  if (semantics.status !== 'satisfied' || !semantics.evidence.some(evidence => evidence.sha256 === settlementSha256)) {
    throw new Error('BTC settlement evidence is outside the frozen funding gate');
  }
  const now = new Date().toISOString();
  const settlement = verifyBtcSettlementEvidence(input.settlement, settlementSha256, registration.registeredAt);
  const candidateInput = structuredClone(input.candidate), candidateReviewSha256 = sha256Hex(candidateInput.bytes);
  if (!protocol.btcStageAQualificationSha256 || candidateReviewSha256 !== protocol.btcStageAQualificationSha256) {
    throw new Error('Production BTC holdout requires the exact Stage A qualification pinned before registration');
  }
  const [rawInputs, candleSource, depthSource, metadata, publicFunding] = structuredClone(input.sources);
  const sources: LineageSources = [{ ...rawInputs, now, currentEngine: engine }, candleSource, depthSource, metadata, publicFunding];
  const facts = { registrationId: registration.id, protocolSha256: registration.protocolSha256, engineSha256: engine.hash,
    window: registration.window, settlementSha256, candidateReviewSha256 };
  return { root, registryPath, registration, protocol, engine, now, settlement, candidateInput, facts, sources };
}

async function requireMaterial(context: ReturnType<typeof reviewedContext>) {
  const { protocol, root, registration, sources } = context;
  const material = await materialChecks(root, protocol, { evaluatorBindingBytes: sources[0].bindingBytes,
    acceptanceBeforeMs: Date.parse(registration.registeredAt) });
  if (material.length) throw new Error(`Frozen BTC material gate failed: ${material[0]}`);
  return verifyBtcCandidateReview(context.candidateInput, protocol, context.registryPath, Date.parse(protocol.frozenAt));
}

/** Reproduce the precise reviewed bytes. The draft carries no signature or right to score. */
export async function draftBtcHoldoutReview(input: BtcHoldoutDraftInput, keyPin: string, expiresAt: string) {
  const context = reviewedContext(input);
  if (!/^[a-f0-9]{64}$/.test(keyPin) || !isIso(expiresAt) || expiresAt <= context.now) throw new Error('Review draft requires a pinned key and a future UTC expiry');
  await requireMaterial(context);
  const { sources, registration } = context;
  if (!sources[2].venueMarks || !sources[2].expectedIndexSha256 || !sources[4]) throw new Error('Review draft requires v6 archive and funding inputs');
  const { manifestBytes, expectedManifestSha256, responseBytes } = sources[4];
  const { history } = verifyPublicFundingBundle(manifestBytes, expectedManifestSha256, responseBytes, sources[0].fundingBytes);
  if (history.observedAt < history.to + context.settlement.finalityLagSeconds) throw new Error('Public funding has not cleared the reviewed settlement finality lag');
  const lineage = await describeBtcInputLineage(sources, registration);
  const facts = { ...context.facts, lineageSha256: lineage.lineageSha256, manifestSha256: lineage.snapshot.manifestSha256 };
  return { ...lineage, facts, reviewBytes: btcHoldoutReviewBytes(facts, keyPin, context.now, expiresAt) };
}

/** Prepare private verified inputs without a writer or evaluator. Only `scoreOnce` consumes admission. */
export async function prepareBtcHoldout(input: BtcHoldoutRunInput) {
  const context = reviewedContext(input);
  const { root, registryPath, registration, protocol, engine, now, settlement, sources } = context;
  const output = assertSafePath(resolve(input.outputDirectory));
  if (!lstatSync(output).isDirectory()) throw new Error('BTC holdout output must be an existing ordinary directory');
  const { lineageSha256, snapshotSha256: manifestSha256 } = input.retained;
  const review = verifyBtcHoldoutReview(input.review, { ...context.facts, manifestSha256, lineageSha256 }, now);
  const retained = structuredClone(input.retained);
  const stageA = await requireMaterial(context);
  const verified = await verifyBtcInputLineage(sources, registration, retained);
  if (!verified.usesVenueMarks() || !verified.archiveCaptures?.length || !sources[4]) {
    throw new Error('BTC admission requires v6, verified continuous depth, and public funding lineage');
  }
  const funding = verified.evaluatorInput().funding;
  if (funding.observedAt < funding.to + settlement.finalityLagSeconds) throw new Error('Public funding has not cleared the reviewed settlement finality lag');
  const evidence = Object.freeze({ settlement, stageA, qualificationSha256: review.signedEnvelopeSha256, expiresAt: review.expiresAt,
    manifestSha256: verified.manifestSha256, lineageSha256: verified.lineageSha256 });

  return {
    preview: { state: 'verified-for-one-use' as const, registrationId: registration.id, captures: verified.archiveCaptures.length, evidence, authority: AUTHORITY },
    scoreOnce(confirm: string) {
      if (confirm !== 'SCORE-ONCE') throw new Error('Explicit SCORE-ONCE confirmation required');
      if (Date.now() >= Date.parse(review.expiresAt)) throw new Error('BTC custody review expired before scoring');
      if (open(registryPath, true, trials => trials.holdout(registration.id)).state !== 'available-once') {
        throw new Error('BTC holdout is outside its available-once state');
      }
      statisticsReady();
      const probe = assertSafePath(join(output, `.holdout-write-probe-${crypto.randomUUID()}`), output);
      writeFlushedFile(probe, '');
      unlinkSync(probe);
      if (engineIdentity(root, protocol.engine.entries).hash !== engine.hash) throw new Error('BTC engine changed during qualification');
      return open(registryPath, false, trials => {
        const { trial } = trials.admitHoldoutTrial(registration.id, { entry: BTC_HOLDOUT_ENTRY, engine,
          candidates: protocol.candidates, config: protocol.config, inputManifestSha256: evidence.manifestSha256, inputLineageSha256: evidence.lineageSha256,
          qualification: { sha256: evidence.qualificationSha256, expiresMs: Date.parse(review.expiresAt) }, stageA, provenance: {
            captures: verified.archiveCaptures!, funding: { sourceDigest: funding.sourceDigest, marketId: funding.market.marketId,
              symbol: funding.market.symbol, from: funding.from, to: funding.to, rows: funding.rows.length, observedAt: funding.observedAt },
          } });
        let evaluation: Evaluation, receipt: { resultRef: string; resultSha256: string };
        try {
          evaluation = evaluateFrozenBtcTrial(verified);
          if (engineIdentity(root, protocol.engine.entries).hash !== engine.hash) throw new Error('BTC engine changed during evaluation');
          const report: Report = { schema: SCHEMA, authority: AUTHORITY, registrationId: registration.id, trialId: trial.id,
            protocolSha256: registration.protocolSha256, evaluationHash: trial.evaluationHash, lineageSha256: evidence.lineageSha256,
            qualificationSha256: evidence.qualificationSha256, stageA, evaluation };
          const bytes = Buffer.from(`${canonicalEvaluatorJson(report)}\n`);
          if (bytes.length > MAX_RESULT_BYTES) throw new Error('BTC holdout result exceeds the sealed artifact limit');
          const resultRef = `result-${trial.id}.json`;
          writeFlushedFile(assertSafePath(join(output, resultRef), output), bytes);
          receipt = { resultRef, resultSha256: sha256Hex(bytes) };
        } catch (error) {
          trials.finish(trial.id, { status: 'failed', outcome: 'evaluation-or-publication-failed', error });
          throw error;
        }
        return trials.finish(trial.id, { status: statuses[evaluation.combined.verdict], outcome: evaluation.combined.verdict, ...receipt });
      });
    },
  };
}

export function inspectBtcHoldoutResult(registryPath: string, directory: string, registrationId: string) {
  return open(registryPath, true, trials => {
    const holdout = trials.holdout(registrationId);
    if (!holdout.use) return { state: holdout.state, authority: AUTHORITY, report: null };
    const trial = trials.get(holdout.use.trialGroupId);
    if (trial.owner.entry !== BTC_HOLDOUT_ENTRY || !trials.verify(trial.id)) throw new Error('BTC result did not originate from the production runner');
    const terminal = trial.terminal;
    if (!terminal?.resultSha256) return { state: 'consumed-without-report', trial, authority: AUTHORITY, report: null };
    const root = assertSafePath(resolve(directory)), filename = `result-${trial.id}.json`;
    if (terminal.resultRef !== filename) throw new Error('Result path differs from the sealed BTC trial');
    const path = assertSafePath(join(root, filename), root), info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_RESULT_BYTES) throw new Error('Invalid sealed BTC result file');
    const bytes = readFileSync(path);
    if (info.size !== bytes.length || sha256Hex(bytes) !== terminal.resultSha256) throw new Error('BTC result differs from its registry seal');
    const report = strictJsonParse(bytes, 32) as Report;
    const digest = (role: string) => trial.inputs.find(row => row.role === role)?.sha256;
    const reportRef = (role: string) => trial.inputs.find(row => row.role === role)?.ref;
    const stageAPin = holdout.registration.protocol.btcStageAQualificationSha256;
    if (stageAPin && (report?.stageA?.qualificationSha256 !== stageAPin || digest('stage-a-qualification') !== stageAPin ||
        report.stageA.developmentResultSha256 !== digest('stage-a-development') ||
        report.stageA.confirmationResultSha256 !== digest('stage-a-confirmation') ||
        `trial:${report.stageA.developmentTrialId}` !== reportRef('stage-a-development') ||
        `trial:${report.stageA.confirmationTrialId}` !== reportRef('stage-a-confirmation'))) throw new Error('BTC result Stage A evidence differs from its registry seal');
    const window = parseUtcWindow(holdout.registration.window)!;
    if (report?.schema !== SCHEMA || canonicalEvaluatorJson(report.authority) !== canonicalEvaluatorJson(AUTHORITY) ||
        report.trialId !== trial.id || report.registrationId !== registrationId || report.evaluationHash !== trial.evaluationHash ||
        report.protocolSha256 !== holdout.registration.protocolSha256 || report.lineageSha256 !== digest('input-lineage') ||
        report.qualificationSha256 !== digest('qualification') || report.evaluation?.inputManifestSha256 !== digest('input-manifest') ||
        report.evaluation?.planSha256 !== holdout.registration.protocol.btcEvaluatorPlanSha256 ||
        report.evaluation?.combined?.verdict !== terminal.outcome || statuses[report.evaluation.combined.verdict] !== trial.status ||
        report.evaluation.scenarios.length !== 4 || report.evaluation.scenarios.some(({ report }) =>
          report.window.fromMs !== window.startMs || report.window.toMs !== window.endMs)) throw new Error('BTC result identity disagrees with the admitted trial');
    return { state: 'sealed', trial, authority: AUTHORITY, report };
  });
}
