/** Exercise the production registry protocol in an exclusively created temporary workspace. */
import { linkSync, lstatSync, mkdtempSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { verifyBtcInputLineage } from './btc-input-lineage';
import { evaluateFrozenBtcTrial } from './btc-frozen-evaluation';
import { canonicalEvaluatorJson } from './btc-execution-evaluator';
import { strictJsonParse } from './paper-release-manifest';
import { assertSafePath, writeFlushedFile } from './backup-verification';
import { parseUtcWindow, type HoldoutProvenance } from './research-holdouts';
import { engineIdentity, ResearchTrials, sha256Hex, type TrialTerminalStatus } from './research-trials';

const ENTRY = 'src/btc-holdout-rehearsal.ts';
const SCHEMA = 'algory-btc-holdout-rehearsal-result-v1';
const AUTHORITY = Object.freeze({ fixtureOnly: true, promotionAuthorized: false, ordersAuthorized: false } as const);
const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
type Result = ReturnType<typeof evaluateFrozenBtcTrial>;
type Report = { schema: typeof SCHEMA; authority: typeof AUTHORITY; registrationId: string; trialId: string;
  protocolSha256: string; evaluationHash: string; inputLineageSha256: string; evaluation: Result };
type RunInput = { registrationId: string; sources: Parameters<typeof verifyBtcInputLineage>[0];
  retained: Parameters<typeof verifyBtcInputLineage>[2]; fixtureCaptures?: HoldoutProvenance['captures']; worker?: Parameters<typeof evaluateFrozenBtcTrial>[1] };

const terminalStatus = {
  void: 'failed', unresolved: 'failed', 'not-promoted': 'completed', inconclusive: 'inconclusive', 'passed-criteria': 'completed',
} as const satisfies Record<Result['combined']['verdict'], TrialTerminalStatus>;

function publish(root: string, report: Report) {
  const ref = `result-${report.trialId}.json`;
  const path = assertSafePath(join(root, ref), root), temporary = `${path}.${crypto.randomUUID()}.tmp`;
  const bytes = Buffer.from(`${canonicalEvaluatorJson(report)}\n`);
  if (bytes.length > MAX_ARTIFACT_BYTES) throw new Error('BTC rehearsal result exceeds the artifact limit');
  writeFlushedFile(temporary, bytes);
  try { linkSync(temporary, path); }
  finally { unlinkSync(temporary); }
  return { resultRef: ref, resultSha256: sha256Hex(bytes) };
}

/** The caller receives no way to point this rehearsal at an operational registry. */
export function createBtcHoldoutRehearsal() {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-holdout-'));
  const registryPath = join(root, 'trials.sqlite');
  const withRegistry = <T>(callback: (trials: ResearchTrials) => T, readonly = true): T => {
    const trials = new ResearchTrials(assertSafePath(registryPath, root), { readonly });
    try { return callback(trials); }
    finally { trials.close(); }
  };
  return {
    root, registryPath,
    register(protocol: unknown) { return withRegistry(trials => trials.registerHoldout(protocol), false); },
    async run({ registrationId, sources, retained, fixtureCaptures, worker }: RunInput) {
      const supplied = fixtureCaptures ? structuredClone(fixtureCaptures) : null;
      const holdout = withRegistry(trials => trials.holdout(registrationId));
      if (holdout.use) throw new Error('Holdout already used; this rehearsal never retries scoring');
      if (holdout.state !== 'available-once') throw new Error('Holdout window has not ended');
      const registration = holdout.registration, protocol = registration.protocol;
      if (!protocol.btcEvaluatorPlanSha256) throw new Error('A committed BTC plan is required');
      const engine = engineIdentity(resolve(import.meta.dir, '..'), protocol.engine.entries);
      if (engine.hash !== registration.engineSha256 || !protocol.engine.entries.includes(ENTRY)) throw new Error('Rehearsal runner or current engine differs from the frozen registration');
      const [inputs, candleSource, depthSource, marketSource, fundingSource] = sources;
      const snapshot = await verifyBtcInputLineage([{ ...inputs, currentEngine: engine, now: new Date().toISOString() }, candleSource, depthSource, marketSource, fundingSource], registration, retained);
      if (snapshot.archiveCaptures && supplied && canonicalEvaluatorJson(snapshot.archiveCaptures) !== canonicalEvaluatorJson(supplied)) {
        throw new Error('Supplied captures differ from the verified BTC archive members');
      }
      const captures = snapshot.archiveCaptures ?? supplied;
      if (!captures) throw new Error('BTC rehearsal requires verified archive members or explicit legacy fixtures');
      const funding = snapshot.evaluatorInput().funding;
      if (!funding) throw new Error('Prospective BTC evaluation requires funding input');
      return withRegistry(trials => {
        const { trial } = trials.admitHoldoutTrial(registrationId, { entry: ENTRY, candidates: protocol.candidates, config: protocol.config, engine,
          inputManifestSha256: snapshot.manifestSha256, inputLineageSha256: snapshot.lineageSha256, provenance: { captures,
            funding: { sourceDigest: funding.sourceDigest, marketId: funding.market.marketId, symbol: funding.market.symbol,
              from: funding.from, to: funding.to, rows: funding.rows.length, observedAt: funding.observedAt } } });
        let receipt: ReturnType<typeof publish>, evaluation: Result;
        try {
          evaluation = evaluateFrozenBtcTrial(snapshot, worker);
          receipt = publish(root, { schema: SCHEMA, authority: AUTHORITY, registrationId, trialId: trial.id,
            protocolSha256: registration.protocolSha256, evaluationHash: trial.evaluationHash, inputLineageSha256: snapshot.lineageSha256, evaluation });
        } catch (error) {
          trials.finish(trial.id, { status: 'failed', outcome: 'fixture-evaluation-failed', error });
          throw error;
        }
        return trials.finish(trial.id, { status: terminalStatus[evaluation.combined.verdict], outcome: evaluation.combined.verdict, ...receipt });
      }, false);
    },
    inspect(registrationId: string) { return inspectBtcHoldoutRehearsal(root, registrationId); },
  };
}

/** Independently inspect a retained rehearsal directory without running the evaluator or opening a writer. */
export function inspectBtcHoldoutRehearsal(directory: string, registrationId: string) {
  const root = assertSafePath(resolve(directory));
  const trials = new ResearchTrials(assertSafePath(join(root, 'trials.sqlite'), root), { readonly: true });
  try {
    const holdout = trials.holdout(registrationId);
    if (!holdout.registration.protocol.engine.entries.includes(ENTRY)) throw new Error('Registration is outside the BTC rehearsal');
    if (!holdout.use) return { holdout, trial: null, report: null };
    const trial = trials.get(holdout.use.trialGroupId);
    if (trial.owner.entry !== ENTRY) throw new Error('Registered trial is outside the BTC rehearsal');
    const pin = trial.terminal?.resultSha256;
    if (!pin) return { holdout, trial, report: null }; // Interrupted or unsealed work grants no result.
    const ref = `result-${trial.id}.json`;
    const path = assertSafePath(join(root, ref), root);
    if (trial.terminal?.resultRef !== ref || !trials.verify(trial.id)) throw new Error('BTC rehearsal registry seal is inconsistent');
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > MAX_ARTIFACT_BYTES) throw new Error('Invalid BTC rehearsal result file');
    const bytes = readFileSync(path);
    if (bytes.length !== stat.size || sha256Hex(bytes) !== pin) throw new Error('BTC rehearsal result differs from its registry seal');
    const report = strictJsonParse(bytes) as Report;
    const window = parseUtcWindow(holdout.registration.window);
    const digestFor = (role: string) => trial.inputs.find(input => input.role === role)?.sha256;
    if (report?.schema !== SCHEMA || canonicalEvaluatorJson(report.authority) !== canonicalEvaluatorJson(AUTHORITY) || report.registrationId !== registrationId ||
        report.protocolSha256 !== holdout.registration.protocolSha256 || report.trialId !== trial.id || report.evaluationHash !== trial.evaluationHash ||
        report.inputLineageSha256 !== digestFor('input-lineage') || report.evaluation?.inputManifestSha256 !== digestFor('input-manifest') ||
        report.evaluation?.planSha256 !== holdout.registration.protocol.btcEvaluatorPlanSha256 ||
        report.evaluation?.combined?.verdict !== trial.terminal?.outcome || terminalStatus[report.evaluation.combined.verdict] !== trial.status ||
        !window || !Array.isArray(report.evaluation.scenarios) || report.evaluation.scenarios.length !== 4 ||
        report.evaluation.scenarios.some(({ report }) => report.window.fromMs !== window.startMs || report.window.toMs !== window.endMs)) {
      throw new Error('BTC rehearsal result identity differs from its registered trial');
    }
    return { holdout, trial, report };
  } finally { trials.close(); }
}
