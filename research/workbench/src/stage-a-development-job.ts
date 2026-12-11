/** Isolated, one-shot replay job for the frozen December 4 Stage A development plan. */
import assert from 'node:assert/strict';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { hostname } from 'node:os';
import { pathToFileURL } from 'node:url';
import { holderLiveness, isStartIdentity, selfStart } from './process-identity';
import { disableTracing, openSqliteSaver } from './checkpointer';
import { canonicalHash, canonicalJson, sha256, UUID } from './ids';
import { assertSafePath } from '../../../src/path-safety';
import { writeFlushedFile } from '../../../src/backup-verification';
import { verifyStageAJobCheckpoint } from './stage-a-job-checkpoint';
import { checkSqliteCompanions } from './workspace';

const root = resolve(import.meta.dir, '../../..');
const archive = join(root, 'data/funding-evidence/btc-stage-a-funded-candidate-family-20261205');
const engine = join(archive, 'reproduction-checkout');
const planSha256 = '2a22a22d556bcfe49a6932ca66c7f860bdefc733af988773c4490b42eb75ae9e';
const registryReceiptSha256 = '57ad8a650357fe45992c12f41ef06e44ae8a213b332c547c8c955c69aa02c09b';
const candidateId = 'btc-hourly-failed-auction-v1';

function pinned(path: string, expected: string) {
  const bytes = readFileSync(path);
  assert.equal(sha256(bytes), expected, 'SHA-256 mismatch: ' + path);
  return bytes;
}

// Publish only fully flushed bytes; an existing destination always wins.
function publishExclusive(path: string, body: string) {
  const temp = path + '.' + crypto.randomUUID() + '.tmp';
  writeFlushedFile(temp, body);
  try { linkSync(temp, path); } finally { unlinkSync(temp); }
}

function cancellationFor(jobId: string, checkpointId: string) {
  return { schema: 'algory-stage-a-pre-score-cancellation-v1', state: 'cancelled', jobId, checkpointId, planSha256 };
}

// The score owner and a pre-score cancellation use one immutable slot, including
// for workers that have already checked their checkpoint and are about to score.
function decideBeforeScore(path: string, jobId: string, checkpointId: string, cancel: boolean) {
  const cancellation = cancellationFor(jobId, checkpointId);
  const body = cancel ? cancellation : { jobId, checkpointId, host: hostname(), pid: process.pid, start: selfStart() };
  try { publishExclusive(path, canonicalJson(body)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const existing = readFileSync(assertSafePath(path), 'utf8');
    assert(existing === canonicalJson(cancellation), 'Scoring already claimed; pre-score decision is closed');
    assert(cancel, 'Job cancelled before scoring');
  }
  if (cancel) console.log(JSON.stringify(cancellation));
}

// Read raw files, not a SQLite connection, so even the original WAL reader index is untouched.
function originalPins() {
  const path = join(root, 'data/research-trials.sqlite');
  return { main: sha256(readFileSync(path)), wal: existsSync(path + '-wal') ? sha256(readFileSync(path + '-wal')) : null };
}

function resumeDirectory(path: string) {
  const base = join(root, 'data'), dir = assertSafePath(resolve(path), base);
  assert(dirname(dir) === base && /^item58-stage-a-job-[A-Za-z0-9]{6}$/.test(basename(dir)),
    'Expected an isolated Stage A replay directory');
  const checkpoint = lstatSync(assertSafePath(join(dir, 'checkpoints.sqlite'), dir));
  assert(checkpoint.isFile() && checkpoint.nlink === 1, 'Expected a private checkpoint database');
  checkSqliteCompanions(dir, ['checkpoints.sqlite']);
  return dir;
}

type RecoveryEvidence = {
  recovery: 'verified-published-evaluation' | 'resumed-seal-comparison';
  recoveryPid: number; recoveryGeneration: number; recoveryClaimSha256: string;
  scoredCheckpoint?: string; sealRecoveryPid?: number;
};

function recoveryEvidence(pid: number, generation: number, claimSha256: string, scoredCheckpoint?: string): RecoveryEvidence {
  return { recoveryPid: pid, recoveryGeneration: generation, recoveryClaimSha256: claimSha256,
    ...(scoredCheckpoint ? { recovery: 'resumed-seal-comparison', scoredCheckpoint, sealRecoveryPid: pid }
      : { recovery: 'verified-published-evaluation' }) };
}

// Verify each existing owner has exited and locate the first unused generation.
function inspectRecoveryClaims(directory: string, jobId: string, checkpointId: string) {
  const host = hostname();
  let previous: RecoveryEvidence | undefined;
  let takeoverReason: 'dead' | 'pid-reused' | null = null;
  for (let generation = 1; ; generation++) {
    const suffix = generation === 1 ? '' : '-' + generation;
    const path = assertSafePath(join(directory, `evaluation-recovery-claim${suffix}.json`), directory);
    if (!existsSync(path)) return { path, generation, previous, takeoverReason };
    const stat = lstatSync(path);
    assert(stat.isFile() && stat.nlink === 1 && stat.size <= 4096, 'Invalid recovery claim file');
    const bytes = readFileSync(path), owner = JSON.parse(bytes.toString('utf8'));
    assert(owner.host === host && owner.jobId === jobId && owner.checkpointId === checkpointId &&
      owner.generation === generation && owner.previousClaimSha256 === (previous?.recoveryClaimSha256 ?? null) &&
      Number.isSafeInteger(owner.pid) && owner.pid > 0 && isStartIdentity(owner.start),
      'Invalid, legacy, or foreign recovery claim');
    const liveness = holderLiveness(owner);
    assert(liveness === 'dead' || liveness === 'pid-reused', 'Recovery owner has not verifiably exited');
    takeoverReason = liveness;
    assert(owner.scoredCheckpoint === undefined || (typeof owner.scoredCheckpoint === 'string' && UUID.test(owner.scoredCheckpoint)),
      'Invalid scored checkpoint in recovery claim');
    previous = recoveryEvidence(owner.pid, generation, sha256(bytes), owner.scoredCheckpoint);
  }
}

// Two contenders that observe the same dead owner must create the same next file exclusively.
function nextRecoveryClaim(directory: string, jobId: string, checkpointId: string, scoredCheckpoint?: string) {
  const { path, generation, previous, takeoverReason } = inspectRecoveryClaims(directory, jobId, checkpointId);
  const start = selfStart();
  assert(isStartIdentity(start), 'Could not establish recovery process identity');
  const body = canonicalJson({ jobId, checkpointId, generation, previousClaimSha256: previous?.recoveryClaimSha256 ?? null,
    takeoverReason, host: hostname(), pid: process.pid, start, ...(scoredCheckpoint && { scoredCheckpoint }) });
  return { path, body, evidence: recoveryEvidence(process.pid, generation, sha256(body), scoredCheckpoint) };
}

// Used only by the process-loss exercise. The supervisor kills its own child after reading this line.
async function waitForProcessLoss(directory: string, jobId: string, checkpointId: string) {
  writeSync(1, JSON.stringify({ directory, jobId, checkpointId, pid: process.pid }) + '\n');
  await new Promise<void>(() => { setInterval(() => {}, 60_000); });
}

// Exercise only: both CLI processes have validated the checkpoint before either may claim it.
async function waitForClaimRelease(directory: string, jobId: string, checkpointId: string, mode: string) {
  const barrier = process.env.ALGORY_STAGE_A_CLAIM_BARRIER;
  if (!barrier) return;
  const path = assertSafePath(barrier, directory);
  assert(dirname(path) === directory && !existsSync(path), 'Expected a fresh release file in the job directory');
  writeSync(1, 'READY ' + JSON.stringify({ jobId, checkpointId, pid: process.pid, mode }) + '\n');
  const deadline = performance.now() + 30_000;
  while (!existsSync(path)) {
    if (performance.now() >= deadline) throw new Error('Pre-score claim barrier timed out');
    await Bun.sleep(5);
  }
}

async function run() {
  const args = Bun.argv.slice(2);
  const mode = args[0];
  const pauseAfterScoreClaim = mode === '--pause-after-score-claim';
  const pauseAfterClaim = mode === '--pause-after-recovery-claim';
  const recovery = mode === '--recover-evaluation' || pauseAfterClaim;
  const recoverReceipt = mode === '--recover-receipt', pauseBeforeReceipt = mode === '--pause-before-receipt';
  const recoverSeal = mode === '--recover-compare-seal', pauseBeforeSeal = mode === '--pause-before-compare-seal';
  const cancel = mode === '--cancel-before-score';
  const reopen = cancel || recovery || recoverSeal || recoverReceipt || mode === '--resume';
  const pauseBefore = mode === '--pause-before-score', pauseAfter = mode === '--pause-after-evaluation';
  assert(!args.length || (args.length === 1 && (pauseBefore || pauseAfterScoreClaim || pauseAfter || pauseBeforeReceipt || pauseBeforeSeal)) ||
    (reopen && args.length === 4 && UUID.test(args[2]) && UUID.test(args[3])),
    'Expected no arguments, a scorer pause mode, or --cancel-before-score/--resume/--recover-evaluation/--recover-receipt/--recover-compare-seal/--pause-after-recovery-claim <directory> <job-id> <checkpoint-id>');
  const before = originalPins();
  const original = JSON.parse(pinned(join(archive, 'trial-registry-receipt.json'), registryReceiptSha256).toString());
  const directory = reopen ? resumeDirectory(args[1]) : mkdtempSync(join(root, 'data/item58-stage-a-job-'));
  const inputs = join(directory, 'development');
  if (!reopen) mkdirSync(inputs);
  const resultFile = join(directory, 'evaluation.json');
  const jobId = reopen ? args[2] : crypto.randomUUID();
  const config = { configurable: { thread_id: jobId }, durability: 'sync' as const };
  const handoffFile = join(directory, 'pre-score.json'), claimFile = join(directory, 'score-claim.json');
  let preScoreId: string | undefined;
  if (reopen) {
    const handoff = JSON.parse(readFileSync(assertSafePath(handoffFile, directory), 'utf8'));
    assert.equal(handoff.jobId, jobId, 'Pre-score job ID mismatch');
    preScoreId = handoff.checkpointId;
    assert(typeof preScoreId === 'string' && UUID.test(preScoreId), 'Invalid pre-score checkpoint ID');
    if (!recoverReceipt && !recoverSeal) assert.equal(preScoreId, args[3], 'Pre-score checkpoint ID mismatch');
    assert.equal(handoff.planSha256, planSha256);
    assert.deepEqual(handoff.originalRegistryPins, before, 'Original registry changed after preparation');
    if (existsSync(claimFile)) {
      const existing = readFileSync(assertSafePath(claimFile, directory), 'utf8');
      if (existing === canonicalJson(cancellationFor(jobId, preScoreId))) {
        assert(cancel, 'Job cancelled before scoring');
      } else {
        assert(!cancel, 'Scoring already claimed; pre-score decision is closed');
      }
    }
    if (recovery || recoverReceipt || recoverSeal) {
      assert(!existsSync(join(directory, 'receipt.json')), 'Job already completed');
      const claim = JSON.parse(readFileSync(assertSafePath(claimFile, directory), 'utf8'));
      assert(claim.jobId === jobId && claim.checkpointId === preScoreId && claim.host === hostname() &&
        Number.isSafeInteger(claim.pid) && claim.pid > 0 && isStartIdentity(claim.start), 'Invalid or foreign score claim');
      const liveness = holderLiveness(claim);
      assert(liveness === 'dead' || liveness === 'pid-reused', 'Scoring process has not verifiably exited');
    } else {
      assert((cancel || !existsSync(claimFile)) && !existsSync(resultFile) && !existsSync(join(directory, 'receipt.json')),
        'Scoring already claimed or completed; refusing another resume');
    }
  }
  const plan = JSON.parse(pinned(join(archive, 'plan.json'), planSha256).toString());
  const python = process.env.ALGORY_RESEARCH_PYTHON || join(root, 'data/btc-statistics-test-env/Scripts/python.exe');

  const files = { 'plan.json': planSha256, 'development-tape.json': plan.development.sha256,
    'development-source.json': plan.development.sourceEvidenceSha256 };
  const sealedReport = () => JSON.parse(pinned(join(archive, 'development-report.json'), original.terminal.resultSha256).toString());
  function publishedResult() {
    for (const [name, pin] of Object.entries(files)) pinned(assertSafePath(join(inputs, name), directory), pin);
    const evaluation = sealedReport().evaluation;
    const expected = Buffer.from(canonicalJson(evaluation) + '\n');
    const stat = lstatSync(assertSafePath(resultFile, directory));
    assert(stat.isFile() && stat.nlink === 1 && stat.size === expected.length, 'Published evaluation differs from seal');
    const bytes = readFileSync(resultFile);
    assert(bytes.equals(expected), 'Published evaluation differs from seal');
    return { resultSha256: sha256(bytes), outcome: evaluation.survivor ? 'historical-criteria-cleared' : 'parked' };
  }

  function publishReceipt(queuedCheckpoint: string, completedCheckpoint: string, resultSha256: string,
    outcome: string, recoveryEvidence?: RecoveryEvidence) {
    const evaluation = JSON.parse(pinned(resultFile, resultSha256).toString());
    const failedAuction = evaluation.trials.filter((t: { rule: string }) => t.rule === candidateId);
    assert.equal(failedAuction.length, 1);
    const scenarios = failedAuction[0].scenarios.filter((s: { cost: number }) => s.cost === 5 || s.cost === 10)
      .map((s: { cost: number; closedCycles: number; excessCashMicros: string; excessMatchedMicros: string; passed: boolean }) =>
        ({ costBps: s.cost, closedCycles: s.closedCycles, excessCashMicros: s.excessCashMicros, excessMatchedMicros: s.excessMatchedMicros, passed: s.passed }));
    assert.deepEqual(scenarios.map((s: { costBps: number }) => s.costBps), [5, 10]);
    const receipt = { jobId, queuedCheckpoint, completedCheckpoint,
      ...recoveryEvidence, ...(recoverReceipt && { receiptRecoveryPid: process.pid }),
      phase: 'development', planSha256, registryReceiptSha256, inputs: original.inputs, trialId: original.id, evaluationHash: original.evaluationHash,
      candidate: original.candidates.find((c: { strategyId: string }) => c.strategyId === candidateId), scenarios, outcome,
      sealedReportSha256: original.terminal.resultSha256, replayedEvaluationSha256: resultSha256, canonicalEvaluationBytesMatch: true, newAdmissions: 0, originalRegistryPinsBeforeAndAfter: before };
    assert.deepEqual(originalPins(), before);
    // Publish complete bytes without replacing a receipt from a concurrent finalizer.
    publishExclusive(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
    console.log(JSON.stringify({ directory, ...receipt }, null, 2));
  }

  if (recoverReceipt) {
    assert(preScoreId);
    // Verify every prior recovery owner has exited, retaining its provenance if it finished the graph.
    // This only inspects existing claims; a receipt writer does not take a graph execution claim.
    const { previous } = inspectRecoveryClaims(directory, jobId, preScoreId);
    const { resultSha256, outcome } = publishedResult();
    await verifyStageAJobCheckpoint(directory, jobId, args[3], resultSha256, preScoreId, previous?.scoredCheckpoint);
    publishReceipt(preScoreId, args[3], resultSha256, outcome, previous);
    return;
  }

  disableTracing();
  const checkpoints = await openSqliteSaver(join(directory, 'checkpoints.sqlite'));
  try {
    const { Annotation, StateGraph, START, END } = await import('@langchain/langgraph');
    const State = Annotation.Root({ planSha256: Annotation<string>(), resultSha256: Annotation<string>(), outcome: Annotation<string>(), verifiedReportSha256: Annotation<string>() });
    let checkpointId: string;
    const graph = new StateGraph(State)
      .addNode('freezeInputs', state => {
        assert.equal(state.planSha256, planSha256);
        for (const [file, pin] of Object.entries(files)) {
          writeFlushedFile(join(inputs, file), pinned(join(archive, file), pin));
        }
        return { planSha256 };
      })
      .addNode('develop', async state => {
        assert.equal(state.planSha256, planSha256);
        // On this explicit recovery path no scorer or Python runtime is loaded.
        assert(!recoverSeal, 'Seal-only recovery cannot run the scoring node');
        if (recovery) return publishedResult();
        // Authenticate archived code before launching it. The scorer checks the full runtime identity again.
        for (const source of plan.engine.sources) pinned(join(engine, source.file), source.sha256);
        pinned(python, plan.engine.extra.pythonExecutableSha256);
        process.env.ALGORY_RESEARCH_PYTHON = python;
        process.env.PYTHONDONTWRITEBYTECODE = '1';
        // This archived entry validates the frozen engine (including the Python runtime),
        // development provenance, tape hash and window, without admitting a new trial.
        const stageA = await import(pathToFileURL(join(engine, 'scripts/btc-stage-a.ts')).href);
        stageA.previewStageAOpportunities(inputs, state.planSha256);
        const tape = JSON.parse(pinned(join(inputs, 'development-tape.json'), plan.development.sha256).toString());
        const scorer = await import(pathToFileURL(join(engine, 'src/btc-stage-a.ts')).href);
        const evaluation = scorer.evaluateStageA(tape, plan.family, plan.policy);
        const bytes = Buffer.from(canonicalJson(evaluation) + '\n');
        writeFlushedFile(resultFile, bytes);
        if (pauseAfter) await waitForProcessLoss(directory, jobId, checkpointId);
        return { resultSha256: sha256(bytes), outcome: evaluation.survivor ? 'historical-criteria-cleared' : 'parked' };
      })
      .addNode('compareSeal', state => {
        const report = sealedReport();
        assert.equal(report.phase, 'development');
        assert.equal(report.trialId, original.id);
        assert.equal(report.evaluationHash, original.evaluationHash);
        assert.equal(report.planSha256, state.planSha256);
        assert.equal(report.tapeSha256, plan.development.sha256);
        assert.equal(state.outcome, original.terminal.outcome);
        const bytes = pinned(resultFile, state.resultSha256);
        assert(bytes.equals(Buffer.from(canonicalJson(report.evaluation) + '\n')), 'Recomputed family differs from seal');
        assert.deepEqual(plan.family, original.candidates.map((c: { strategyId: string }) => c.strategyId));
        for (const c of original.candidates) {
          assert.equal(c.artifactHash, canonicalHash({ strategyId: c.strategyId, engine: plan.engine.hash }));
          assert.deepEqual(c.params, {});
          assert.equal(c.configId, c.strategyId + ':' + canonicalHash(c.params).slice(0, 8));
        }
        return { verifiedReportSha256: original.terminal.resultSha256 };
      })
      .addEdge(START, 'freezeInputs').addEdge('freezeInputs', 'develop').addEdge('develop', 'compareSeal').addEdge('compareSeal', END)
      .compile({ checkpointer: checkpoints.saver, interruptBefore: pauseBeforeSeal ? ['develop', 'compareSeal'] : ['develop'] });

    if (!reopen) await graph.invoke({ planSha256 }, config);
    // Select the next exclusive claim slot before reading the latest graph state.
    // If a contender advances the graph after that read, it must own this slot.
    const recoveryClaim = preScoreId && (recovery || recoverSeal)
      ? nextRecoveryClaim(directory, jobId, preScoreId, recoverSeal ? args[3] : undefined) : null;
    const pending = await graph.getState(config);
    const pendingId = pending.config.configurable?.checkpoint_id;
    assert(typeof pendingId === 'string' && UUID.test(pendingId), 'Missing pending checkpoint ID');
    if (recoverSeal) {
      assert.equal(pendingId, args[3], 'Expected the latest scored checkpoint');
      assert.deepEqual(pending.next, ['compareSeal']);
      assert(preScoreId && pending.parentConfig?.configurable?.checkpoint_id === preScoreId,
        'Scored checkpoint does not descend from the pre-score handoff');
      assert.deepEqual(pending.values, { planSha256, ...publishedResult() });
      checkpointId = preScoreId;
    } else {
      assert.deepEqual(pending.next, ['develop']);
      assert.deepEqual(pending.values, { planSha256 });
      checkpointId = pendingId;
      if (reopen) assert.equal(checkpointId, args[3], 'Expected the latest checkpoint for this job');
      else writeFlushedFile(handoffFile, canonicalJson({ jobId, checkpointId, planSha256, originalRegistryPins: before }));
      if (pauseBefore) await waitForProcessLoss(directory, jobId, checkpointId);
    }
    if (recoveryClaim) {
      // Check the bytes before admitting this owner. A stale contender loses at exclusive creation.
      if (!recoverSeal) publishedResult();
      writeFlushedFile(recoveryClaim.path, recoveryClaim.body);
      if (pauseAfterClaim) await waitForProcessLoss(directory, jobId, checkpointId);
    } else {
      assert(!existsSync(resultFile));
      if (cancel || mode === '--resume') await waitForClaimRelease(directory, jobId, checkpointId, mode);
      decideBeforeScore(claimFile, jobId, checkpointId, cancel);
      if (cancel) return;
      if (pauseAfterScoreClaim) await waitForProcessLoss(directory, jobId, checkpointId);
    }
    await graph.invoke(null, config);
    const finished = await graph.getState(config);
    if (pauseBeforeSeal) {
      assert.deepEqual(finished.next, ['compareSeal']);
      assert.equal(finished.parentConfig?.configurable?.checkpoint_id, checkpointId);
      const scoredId = finished.config.configurable?.checkpoint_id;
      assert(typeof scoredId === 'string' && UUID.test(scoredId));
      await waitForProcessLoss(directory, jobId, scoredId);
    }
    assert.deepEqual(finished.next, []);
    if (recoverSeal) assert.equal(finished.parentConfig?.configurable?.checkpoint_id, pendingId);
    assert.equal(finished.values.verifiedReportSha256, original.terminal.resultSha256);
    assert.deepEqual(originalPins(), before);
    const { resultSha256, outcome } = finished.values;
    const completedId = finished.config.configurable?.checkpoint_id;
    assert(typeof completedId === 'string' && UUID.test(completedId), 'Missing terminal checkpoint ID');
    if (pauseBeforeReceipt) await waitForProcessLoss(directory, jobId, completedId);
    if (recoverSeal) await verifyStageAJobCheckpoint(directory, jobId, completedId, resultSha256, checkpointId, pendingId);
    publishReceipt(checkpointId, completedId, resultSha256, outcome, recoveryClaim?.evidence);
  } finally { checkpoints.close(); }
}
if (import.meta.main) await run();
