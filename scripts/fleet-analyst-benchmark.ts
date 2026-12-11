/** Prepare and grade a read-only Fleet investigation. Paid dispatch admits only the synthetic fixture. */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { canonicalHash } from '../research/workbench/src/ids';
import { assertSafePath, writeFlushedFile } from '../src/backup-verification';
import { buildFleetAnalystPacket, fleetAnalystBaseline, fleetAnalystPrompt, gradeFleetAnalyst, maxFleetAnalystCases, parseFleetAnalystPacket } from '../src/fleet-analyst-benchmark';
import { DecisionJournal, type DecisionEntry } from '../src/journal';
import { isIso, sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { Store } from '../src/store';
import { withShadowModelSnapshot } from './btc-shadow-model-costs';
import { dispatchGeminiBenchmark, readPinnedReviewerBytes, verifyGeminiBenchmarkDispatch } from './workbench-reviewer-dispatch';

export function fleetAnalystFixture(version: 1 | 2 = 1) {
  const store = new Store(':memory:');
  try {
    const journal = new DecisionJournal(store, 100, null);
    const start = Date.parse('2026-12-01T12:00:00.000Z');
    const stamp = (offset: number) => new Date(start + offset).toISOString();
    const base = { time: stamp(0), botId: 'fixture-btc', strategyId: 'fixture-baseline', symbol: 'BTC', rationale: 'Private fixture rationale' };
    const book = { bookReceivedAt: stamp(-5), bookPublicationTimeMs: start - 10, bestBid: 90_000.1, bestAsk: 90_001.2 };
    const stats = { statsPublicationTimeMs: start - 15, mark: 90_000.8, fundingRate: -0.0000127 };
    const checks = [{ check: 'book-ready', pass: true }, { check: 'spread-limit', pass: false, detail: 'Private check detail' }];
    const cases: Pick<DecisionEntry, 'decision' | 'inputs' | 'riskChecks'>[] = [
      { decision: 'skip', inputs: { evidenceVersion: 1, stage: 'strategy-proposal', ...book, ...stats, samples: 0, positionQuantity: 0 }, riskChecks: checks },
      { decision: 'hold', inputs: { evidenceVersion: 1, stage: 'before-proposal', ...book, ...stats, fundingRate: 0, positionQuantity: -0.015 }, riskChecks: [checks[0]] },
      { decision: 'skip', inputs: { evidenceVersion: 1, ...book, ...stats, bookReceivedAt: stamp(1), statsPublicationTimeMs: start + 1 }, riskChecks: checks },
      { decision: 'guard-pause', inputs: { evidenceVersion: 1, stage: 'before-proposal', ...book, bookPublicationTimeMs: start },
        riskChecks: [...checks, { check: 'stats-stale', pass: false }] },
      { decision: 'hold', inputs: { ...book, ...stats, stage: 'strategy-proposal' } },
      { decision: 'reject', inputs: { evidenceVersion: 1, stage: 'paper-outcome', ...book, bookReceivedAt: stamp(0), bookPublicationTimeMs: start,
        ...stats, statsPublicationTimeMs: start }, riskChecks: Array.from({ length: 33 }, (_, index) => ({ check: `fixture-${index}`, pass: index !== 32 })) },
      { decision: 'submit', inputs: { evidenceVersion: 1, stage: 'paper-submission', ...book, ...stats, samples: 84, positionQuantity: 0 }, riskChecks: [checks[0]] },
      { decision: 'partial', inputs: { evidenceVersion: 1, stage: 'paper-outcome', positionQuantity: 0.0049 }, riskChecks: [checks[0]] },
    ];
    for (const row of cases) journal.record({ ...base, ...row });
    return buildFleetAnalystPacket(journal, cases.map((_, index) => index + 1), version);
  } finally { store.db.close(); }
}

const parseFleetJson = (bytes: Uint8Array) => strictJsonParse(bytes, undefined, { exactNumbers: true });
function fixtureVersion(packetSha256: string): 1 | 2 {
  switch (packetSha256) {
    case '2589d4d02c290ce5d116374220d9141a3307420cc39a5590e576fb371144674e': return 1;
    case '9e961064bda9f33e222599ec76bab7e34f533836a65fda7ecc281bbb9d641f51': return 2;
    default: throw new Error('Paid Fleet dispatch accepts only the frozen synthetic fixture');
  }
}
const dispatchPrompt = (packetSha256: string) => fleetAnalystPrompt(packetSha256, fixtureVersion(packetSha256));

const profile = {
  name: 'fleet-analyst',
  parsePacketBytes: parseFleetJson,
  parsePredictionBytes: parseFleetJson,
  parsePacket: parseFleetAnalystPacket,
  costInputParser: (packetSha256: string) => fixtureVersion(packetSha256) === 2 ? parseFleetJson : strictJsonParse,
  validateCostPlan(input: unknown, packetSha256: string, model: string) {
    const version = fixtureVersion(packetSha256);
    const plan = input as { schema?: string; packetSha256?: string; model?: string; from?: string; to?: string;
      maximumCostMicros?: string; maximumPromptTokens?: number } | null;
    if (!plan || typeof plan !== 'object' || Array.isArray(plan) || Object.keys(plan).length !== (version === 2 ? 7 : 6) ||
        plan.schema !== `algory-fleet-analyst-cost-plan-v${version}` || plan.packetSha256 !== packetSha256 || plan.model !== model ||
        !isIso(plan.from) || !isIso(plan.to) || plan.from >= plan.to || Date.parse(plan.to) - Date.parse(plan.from) > 86_400_000 ||
        typeof plan.maximumCostMicros !== 'string' || !/^[1-9][0-9]{0,9}$/.test(plan.maximumCostMicros)) throw new Error('Invalid frozen Fleet analyst cost plan');
    const limits = { model, from: plan.from, to: plan.to, maximumCostMicros: plan.maximumCostMicros };
    if (version === 1) return limits;
    if (typeof plan.maximumPromptTokens !== 'number') throw new Error('Scoped Fleet cost plan requires maximumPromptTokens');
    return { ...limits, maximumPromptTokens: plan.maximumPromptTokens };
  },
  usageRole: (packetSha256: string) => `fleet-analyst-${packetSha256.slice(0, 32)}`,
  bindPredictions(packet: ReturnType<typeof parseFleetAnalystPacket>, input: unknown, model: string, attemptId: string) {
    gradeFleetAnalyst(packet, input);
    return { ...input as ReturnType<typeof fleetAnalystBaseline>, model, attemptIds: [attemptId] };
  },
  countPredictions: (predictions: ReturnType<typeof fleetAnalystBaseline>) => predictions.cases.length,
};

export function dispatchFleetAnalyst(input: Parameters<typeof dispatchGeminiBenchmark>[0],
  transport?: Parameters<typeof dispatchGeminiBenchmark>[3], clock?: () => string) {
  return dispatchGeminiBenchmark(input, dispatchPrompt, profile, transport, clock);
}

export function verifyFleetAnalystDispatch(input: Parameters<typeof verifyGeminiBenchmarkDispatch>[0]) {
  const { packet, predictions, ...receipt } = verifyGeminiBenchmarkDispatch(input, dispatchPrompt, profile);
  const { model, attemptIds, ...answers } = predictions;
  return { ...receipt, baselineProviderCostMicros: '0', comparison: gradeFleetAnalyst(packet, answers), synthetic: true };
}

function fromSnapshot(file: string, pin: string, ids: number[], version: 1 | 2) {
  return withShadowModelSnapshot(file, pin, db => {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF');
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='decision_history'").get()) throw new Error('Expected a saved Fleet decision journal');
    const read = db.query<{ inputs: string | null; risk_checks: string | null }, [number, number]>(`SELECT id, time, bot_id, strategy_id, symbol,
      decision, quantity, price, side, CASE WHEN length(CAST(inputs AS BLOB))<=16384 THEN inputs ELSE NULL END AS inputs,
      CASE WHEN risk_checks IS NULL OR length(CAST(risk_checks AS BLOB))<=32768 THEN risk_checks ELSE '[null]' END AS risk_checks
      FROM decision_history WHERE id<? ORDER BY id DESC LIMIT ?`);
    return buildFleetAnalystPacket({ historyBeforeId: (id, limit = 1) => read.all(id, limit).map(row => ({ ...row,
      inputs: row.inputs === null ? null : parseFleetJson(Buffer.from(row.inputs)),
      risk_checks: row.risk_checks === null ? null : parseFleetJson(Buffer.from(row.risk_checks)) })) }, ids, version);
  });
}

const encode = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const usage = [
  'Usage: bun scripts/fleet-analyst-benchmark.ts prepare-fixture <new-directory> [--scoped]',
  '       bun scripts/fleet-analyst-benchmark.ts prepare-snapshot <standalone.sqlite> <snapshot-sha256> <new-directory> <decision-id> [...] [--scoped]',
  '       bun scripts/fleet-analyst-benchmark.ts grade <packet.json> <packet-file-sha256> <answers.json> <answers-file-sha256>',
  '       bun scripts/fleet-analyst-benchmark.ts dispatch <packet.json> <packet-file-sha256> <cost-plan.json> <cost-plan-file-sha256> <rate-card.json> <rate-card-file-sha256>',
  '       bun scripts/fleet-analyst-benchmark.ts verify-dispatch <packet.json> <packet-file-sha256> <cost-plan.json> <cost-plan-file-sha256> <rate-card.json> <rate-card-file-sha256> <receipt-file-sha256>',
].join('\n');

function publish(packet: ReturnType<typeof parseFleetAnalystPacket>, directory: string, scope: { synthetic: boolean; snapshotSha256?: string; decisionIds?: number[] }) {
  const root = assertSafePath(directory), baseline = fleetAnalystBaseline(packet);
  const bytes = encode(packet), answers = encode(baseline);
  mkdirSync(root);
  writeFlushedFile(join(root, 'packet.json'), bytes);
  writeFlushedFile(join(root, 'baseline.json'), answers);
  const receipt = { ...scope, packetSha256: baseline.packetSha256, packetFileSha256: sha256Hex(bytes), baselineFileSha256: sha256Hex(answers),
    cases: packet.cases.length, releaseAuthorized: false };
  writeFlushedFile(join(root, 'receipt.json'), encode(receipt));
  return receipt;
}

if (import.meta.main) {
  const [command, ...args] = Bun.argv.slice(2);
  const scoped = (command === 'prepare-fixture' || command === 'prepare-snapshot') && args.at(-1) === '--scoped';
  if (scoped) args.pop();
  const version = scoped ? 2 : 1;
  try {
    if (command === '--help' && !args.length) console.log(usage);
    else if (command === 'prepare-fixture' && args.length === 1) console.log(JSON.stringify(publish(fleetAnalystFixture(version), args[0], { synthetic: true })));
    else if (command === 'prepare-snapshot' && args.length >= 4 && args.length <= maxFleetAnalystCases + 3) {
      const [file, snapshotSha256, out, ...rawIds] = args;
      if (!rawIds.every(id => /^[1-9][0-9]{0,15}$/.test(id))) throw new Error('Expected exact Fleet decision IDs');
      const decisionIds = rawIds.map(Number);
      const packet = fromSnapshot(file, snapshotSha256, decisionIds, version);
      console.log(JSON.stringify(publish(packet, out, { synthetic: false, snapshotSha256, decisionIds })));
    } else if (command === 'grade' && args.length === 4) {
      const [packet, predictions] = [0, 2].map(index => parseFleetJson(readPinnedReviewerBytes(args[index], args[index + 1])));
      const result = gradeFleetAnalyst(parseFleetAnalystPacket(packet), predictions);
      console.log(JSON.stringify({ ...result, cost: { status: 'unattributed' } }, null, 2));
      process.exitCode = result.qualityPass ? 0 : 1;
    } else if ((command === 'dispatch' && args.length === 6) || (command === 'verify-dispatch' && args.length === 7)) {
      const [packet, costPlan, rateCard] = [0, 2, 4].map(index => ({ bytes: readPinnedReviewerBytes(args[index], args[index + 1]), sha256: args[index + 1] }));
      const inputs = { root: resolve('data/fleet-analyst-dispatch'), packet, costPlan, rateCard };
      const result = command === 'dispatch' ? await dispatchFleetAnalyst({ ...inputs, apiKey: process.env.ALGORY_FLEET_ANALYST_GEMINI_KEY }) :
        verifyFleetAnalystDispatch({ ...inputs, receiptSha256: args[6] });
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.withinFrozenBudget === true && ('comparison' in result ? result.comparison.qualityPass : result.state === 'captured') ? 0 : 1;
    } else throw new Error(usage);
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
