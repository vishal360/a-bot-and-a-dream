/** Prospective holdout book CLI (docs/RESEARCH_TRIALS.md, "Prospective holdout book").
 *  Bounded inspection, dry-run validation and an explicit freeze. There is deliberately no admit,
 *  consume, score or override command: a holdout can only be consumed by a future frozen
 *  evaluation runner calling ResearchTrials.admitHoldoutTrial before it scores.
 *
 *  Usage:
 *    bun run scripts/research-holdouts.ts validate --protocol <file.json>
 *    bun run scripts/research-holdouts.ts freeze --protocol <file.json> --confirm FREEZE
 *    bun run scripts/research-holdouts.ts list [--limit 20]
 *    bun run scripts/research-holdouts.ts show <registration-id>
 *  Options: --binding <file.json> for a protocol with a BTC evaluator plan;
 *           --db <registry.sqlite> (default $ALGORY_RESEARCH_TRIALS_DB or data/research-trials.sqlite)
 */
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { ResearchTrials, engineIdentity, sha256Hex, trialsPath, type StageARegistryProof } from '../src/research-trials';
import { BTC_PRODUCTION_HOLDOUT_ENTRY, HOLDOUT_LIMITS, validateHoldoutProtocol, type HoldoutProtocol } from '../src/research-holdouts';
import { verifyBtcCandidateReview } from '../src/btc-holdout-qualification';
import { StrategyRegistry, artifactHash } from '../src/strategies/registry';
import { builtinStrategies } from '../src/strategies/builtin';
import { researchStrategies } from '../src/strategies/research';
import { validateParams } from '../src/strategies/types';
import { canonicalParams } from '../src/promotion';
import { inspectAcceptance } from './inspect-lighter-acceptance';
import { hashAcceptanceSources, readEvidenceFile, type EvidenceHash } from './lighter-acceptance-evidence';
import { verifyLighterBtcFeeBinding } from '../src/lighter-fee-schedule';
import { BTC_HOURLY_BREAKOUT, BTC_PREFLIGHT_INPUT_LIMITS, checkBtcEvaluatorPlanAtFreeze } from '../src/btc-preflight-binding';
import { strictJsonParse } from '../src/paper-release-manifest';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const EVIDENCE_PATH = /^(?:docs|research|scripts|src|data\/(?:funding|funding-evidence|holdout-evidence))\/[A-Za-z0-9_./-]{1,180}$/;
type Inspector = (directory: string) => Promise<{ status: string; sustainedFeedAccepted: boolean; reportSha256?: string }>;
export type MaterialOptions = { inspect?: Inspector; acceptanceDirectory?: (id: string) => string; evaluatorBindingBytes?: Uint8Array; acceptanceBeforeMs?: number };
const canonicalSources = (sources: EvidenceHash[]) => JSON.stringify([...sources].map(({ file, bytes, sha256 }) => ({ file, bytes, sha256 })).sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
/** The sustained-feed evidence must be the exact report bytes the inspector verified, for a
 *  BTC-only observation of market 1, produced by the CURRENT observer sources. */
async function sustainedFeedFailures(root: string, directory: string, expectedSha256: string, inspect: Inspector, acceptanceBeforeMs?: number): Promise<string[]> {
  const failures: string[] = [];
  const inspection = await inspect(directory);
  if (inspection.status !== 'verified-completed' || inspection.sustainedFeedAccepted !== true) failures.push('acceptance run is not a verified sustained observation');
  let evidence: Awaited<ReturnType<typeof readEvidenceFile>>;
  try { evidence = await readEvidenceFile(directory, 'report.json'); } // bounded ordinary file, no links
  catch (e) { failures.push(`report.json unreadable: ${(e as Error).message.slice(0, 160)}`); return failures; }
  const { record: report, hash } = evidence;
  if (hash.sha256 !== inspection.reportSha256 || hash.sha256 !== expectedSha256) failures.push('report.json bytes differ from the inspected report or the gate sha256');
  if (acceptanceBeforeMs !== undefined && (!Number.isFinite(Date.parse(report?.endedAt)) || Date.parse(report.endedAt) > acceptanceBeforeMs)) {
    failures.push('acceptance observation did not finish before registration');
  }
  const metadata = Array.isArray(report?.metadata) ? report.metadata : [], markets = Array.isArray(report?.markets) ? report.markets : [];
  if (JSON.stringify(report?.symbols) !== JSON.stringify(['BTC']) || metadata.length !== 1 || metadata[0]?.symbol !== 'BTC' || metadata[0]?.market_id !== 1 ||
      markets.length !== 1 || markets[0]?.marketId !== 1 || markets[0]?.tradesObserved !== true)
    failures.push('acceptance report must be a BTC-only observation of Lighter market 1');
  if (!Array.isArray(report?.sources) || canonicalSources(report.sources) !== canonicalSources(await hashAcceptanceSources(root)))
    failures.push('acceptance report observer source hashes differ from the current acceptance sources');
  return failures;
}

/** Material checks behind `freeze`. Each satisfied gate must point at actual bytes:
 *  - sustained-feed: `acceptance:<uuid>`, re-inspected from disk as a verified-completed 24-hour
 *    run; report.json is read again (bounded) and its SHA-256 must equal both the inspected report
 *    and the gate digest; the report must be BTC-only on market 1 and its observer source hashes
 *    must equal the current acceptance sources;
 *  - evaluation-runner: a file listed in engine.entries, hash-matched;
 *  - funding-semantics: hash-matched local settlement evidence;
 *  - fee-tier: hash-matched structured BTC regular IOC fee profile, bound to protocol rates.
 *  Generic candidates match the strategy registry. The dedicated BTC plan checks its fixed
 *  rule and source hash against the same current engine closure used by preflight. */
export async function materialChecks(root: string, protocol: HoldoutProtocol, options: MaterialOptions = {}): Promise<string[]> {
  const inspect = options.inspect ?? inspectAcceptance, acceptanceDirectory = options.acceptanceDirectory ?? ((id: string) => resolve(root, 'data/acceptance', id));
  const failures: string[] = [];
  let engine: ReturnType<typeof engineIdentity> | undefined;
  let feeBytes: Uint8Array | undefined;
  const registry = new StrategyRegistry();
  for (const strategy of [...builtinStrategies, ...researchStrategies]) registry.register(strategy);
  protocol.candidates.forEach((c, i) => {
    if (protocol.btcEvaluatorPlanSha256 && c.strategyId === BTC_HOURLY_BREAKOUT.id) return;
    try {
      const strategy = registry.get(c.strategyId);
      if (artifactHash(strategy) !== c.artifactHash) failures.push(`candidates[${i}]: artifact hash differs from the current ${c.strategyId} source`);
      if (canonicalParams(validateParams(strategy, c.params)) !== canonicalParams(c.params)) failures.push(`candidates[${i}]: params are not the fully resolved valid set`);
    } catch (e) { failures.push(`candidates[${i}]: ${(e as Error).message}`); }
  });
  try {
    for (const entry of protocol.engine.entries) assertSafePath(resolve(root, entry), root);
    engine = engineIdentity(root, protocol.engine.entries);
    if (engine.hash !== protocol.engine.hash) failures.push('engine.hash differs from the current source closure of engine.entries');
  } catch (e) { failures.push(`engine: ${(e as Error).message}`); }
  const readMatchedFile = (ref: string, sha256: string, maxBytes = 16 * 1024 * 1024) => {
    if (!EVIDENCE_PATH.test(ref) || ref.split('/').some(part => part === '..' || part === '.')) throw new Error('ref must be a repo-relative evidence path');
    const path = assertSafePath(resolve(root, ref), root);
    if (!existsSync(path) || !lstatSync(path).isFile() || lstatSync(path).size > maxBytes) throw new Error('evidence file missing or not a bounded ordinary file');
    const bytes = readFileSync(path);
    if (bytes.length > maxBytes || sha256Hex(bytes) !== sha256) throw new Error('evidence bytes do not match sha256 or the size limit');
    return bytes;
  };
  for (const [gate, entry] of Object.entries(protocol.gates)) {
    if (entry.status !== 'satisfied') continue;
    for (const [i, ev] of entry.evidence.entries()) {
      const at = `gates.${gate}.evidence[${i}]`;
      try {
        if (gate === 'sustained-feed') {
          const id = /^acceptance:(.+)$/.exec(ev.ref)?.[1];
          if (!id || !UUID.test(id)) { failures.push(`${at}: ref must be acceptance:<run-uuid>`); continue; }
          for (const failure of await sustainedFeedFailures(root, acceptanceDirectory(id), ev.sha256, inspect, options.acceptanceBeforeMs)) failures.push(`${at}: ${failure}`);
        } else if (gate === 'evaluation-runner' && !protocol.engine.entries.includes(ev.ref)) failures.push(`${at}: runner must be one of engine.entries`);
        else {
          const bytes = readMatchedFile(ev.ref, ev.sha256, gate === 'fee-tier' ? 16 * 1024 : undefined);
          if (gate === 'fee-tier') {
            verifyLighterBtcFeeBinding(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), protocol.costs);
            if (entry.evidence.length === 1) feeBytes = bytes;
          }
        }
      } catch (e) { failures.push(`${at}: ${(e as Error).message}`); }
    }
  }
  if (protocol.btcEvaluatorPlanSha256) {
    if (!options.evaluatorBindingBytes) failures.push('BTC evaluator plan is pinned; supply --binding <file>');
    if (!feeBytes) failures.push('BTC evaluator plan needs exactly one verified fee-tier artifact');
    if (options.evaluatorBindingBytes && feeBytes && engine) {
      failures.push(...checkBtcEvaluatorPlanAtFreeze(protocol, options.evaluatorBindingBytes, feeBytes, engine).map(issue => `${issue.field}: ${issue.reason}`));
    }
  } else if (options.evaluatorBindingBytes) failures.push('--binding requires btcEvaluatorPlanSha256 in the protocol');
  return failures;
}

function readBoundedFile(file: string, limit: number, label: string) {
  const path = assertSafePath(resolve(file));
  if (!existsSync(path) || !lstatSync(path).isFile() || lstatSync(path).size > limit) throw new Error(`${label} must be an ordinary file of at most ${limit / 1024} KiB`);
  const bytes = readFileSync(path);
  if (bytes.length > limit) throw new Error(`${label} exceeds its size bound`);
  return bytes;
}
const report = (validation: ReturnType<typeof validateHoldoutProtocol>) => ({
  valid: validation.errors.length === 0 && !validation.draft, draft: validation.draft, errors: validation.errors,
  remainingGateWork: validation.openGates.map(g => ({ gate: g.gate, reason: g.reason, work: g.work })), protocolSha256: validation.protocolSha256,
});

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const args = process.argv.slice(2), command = args[0];
  const arg = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : null; };
  const db = () => arg('db') ? resolve(arg('db')!) : trialsPath(root);
  if (!command || command === '--help') {
    console.log('Usage: bun run scripts/research-holdouts.ts validate|freeze --protocol <file> [--binding <file>] [--stage-a <qualification.json> --stage-a-dir <audit-dir>] [--confirm FREEZE] | list [--limit N] | show <id>\nRead-only except freeze. No admit, consume, score or override command exists.');
  } else if (command === 'validate' || command === 'freeze') {
    const file = arg('protocol');
    if (!file) throw new Error('--protocol <file> required');
    const bytes = readBoundedFile(file, HOLDOUT_LIMITS.protocolBytes, 'Protocol');
    const raw = strictJsonParse(bytes);
    const fileSha256 = sha256Hex(bytes);
    const validation = validateHoldoutProtocol(raw);
    const binding = arg('binding');
    const material = validation.protocol ? await materialChecks(root, validation.protocol, { evaluatorBindingBytes: binding ? readBoundedFile(binding, BTC_PREFLIGHT_INPUT_LIMITS.binding, 'BTC evaluator binding') : undefined }) : [];
    let stageA: StageARegistryProof | undefined;
    const protocol = validation.protocol, qualification = arg('stage-a'), stageADirectory = arg('stage-a-dir');
    if (protocol?.engine.entries.includes(BTC_PRODUCTION_HOLDOUT_ENTRY)) {
      if (!qualification || !stageADirectory) material.push('Production BTC requires --stage-a and --stage-a-dir');
      else if (!validation.draft && !material.length) {
        try {
          stageA = verifyBtcCandidateReview({ bytes: readBoundedFile(qualification, 64 * 1024, 'Stage A qualification'), stageADirectory },
            protocol, db(), Date.parse(protocol.frozenAt));
        } catch (error) { material.push(`Stage A: ${(error as Error).message}`); }
      }
    } else if (qualification || stageADirectory || protocol?.btcStageAQualificationSha256) {
      material.push('Stage A qualification is only accepted by the production BTC runner');
    }
    const result: Record<string, unknown> = { ...report(validation), materialFailures: material, protocolFileSha256: fileSha256, registered: false,
      scope: 'Preregistration only; no scoring, promotion, risk change or trading authority' };
    const ok = result.valid === true && material.length === 0;
    if (command === 'freeze' && ok) {
      if (arg('confirm') !== 'FREEZE') throw new Error('Explicit --confirm FREEZE required');
      const trials = new ResearchTrials(db());
      try { result.registration = trials.registerHoldout(raw, { stageA }); result.registered = true; } finally { trials.close(); }
    } else if (command === 'freeze') result.refused = validation.draft ? 'Draft protocol: remaining gate work must be completed with real evidence' : 'Protocol failed validation or material checks';
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.registered === true || (command === 'validate' && ok) ? 0 : 1;
  } else if (command === 'list' || command === 'show') {
    if (!existsSync(db())) { console.log(JSON.stringify({ registry: 'absent', holdouts: [] })); process.exit(0); }
    const trials = new ResearchTrials(db(), { readonly: true });
    try {
      if (command === 'show') {
        if (!args[1] || !UUID.test(args[1])) throw new Error('show <registration-id> required');
        console.log(JSON.stringify(trials.holdout(args[1]), null, 2));
      } else {
        const limit = Math.trunc(Number(arg('limit') ?? 20));
        if (!Number.isFinite(limit) || limit < 1) throw new Error('Invalid --limit');
        console.log(JSON.stringify({ schema: trials.schema, holdouts: trials.holdouts(limit).map(h => ({ id: h.registration.id, registeredAt: h.registration.registeredAt,
          window: h.registration.window, title: h.registration.protocol.title, protocolSha256: h.registration.protocolSha256, state: h.state, trial: h.trial })) }, null, 2));
      }
    } finally { trials.close(); }
  } else throw new Error(`Unknown command ${command}; use --help`);
}
