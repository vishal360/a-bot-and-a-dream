import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readShadowModelCosts } from '../scripts/btc-shadow-model-costs';
import { AgentUsageLedger } from '../src/agent-usage';
import { compareShadowCounterfactualFixture as compare, compareShadowCounterfactualBatchFixture, NO_MODEL_RULE } from '../src/btc-shadow-counterfactual-fixture';
import { type ShadowCostReadback } from '../src/btc-shadow-veto';
import {
  captureBtcShadowVetoConsumptionFixture as capture, FIXTURE_PAIR_SCHEMA, FIXTURE_TRANSPORT_SCHEMA,
  type FixturePin,
} from '../src/btc-shadow-veto-consumption-fixture';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';

const pinned = (bytes: Uint8Array): FixturePin => ({ bytes, sha256: sha256Hex(bytes) });
const pin = (value: unknown) => pinned(canonicalBytes(value));
const decode = (source: FixturePin) => JSON.parse(new TextDecoder().decode(source.bytes));

const frozenAt = '2026-01-01T00:00:00.000Z';
const time = (ms: number) => new Date(Date.parse(frozenAt) + ms).toISOString();
const pairId = 'veto';
const decidedAt = time(1000);
const closedAt = time(2000);
const role = 'shadow-counterfactual-fixture';
const policy = { schema: 'btc-shadow-fixture-plan-v1', synthetic: true, frozenAt,
  quantityBtcE8: '1500000', oneWayCostBps: 5, closeAfterMs: 1000 };
const policyPin = pin(policy);
const protocol = {
  candidateSha256: pin(NO_MODEL_RULE).sha256, evaluatorPlanSha256: policyPin.sha256,
  frozenAt, minimumPairs: 1, minimumDisagreements: 1,
  modelCostPolicy: { role, usageBinding: 'pinned-pair-attempts-v1', quoteNumerator: '1', quoteDenominator: '1' },
};
const protocolSha256 = pin(protocol).sha256;
const pairPin = pin({ schema: FIXTURE_PAIR_SCHEMA, protocolSha256, pairId, decidedAt, deterministic: 'allow' });
const responseWire = '{ "action": "block" }\n';

function captureSelectedAttempt(dbPath: string) {
  const db = new Database(dbPath, { create: true });
  try {
    const ledger = new AgentUsageLedger(db, JSON.stringify({ version: 'fixture-v1', dailyMicros: 100,
      models: { fixture: { inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 1_000_000,
        cachedMicrosPerMillion: 0, reserveMicros: 10 } } }));
    const reservedAt = time(100);
    const attempt = db.transaction(() => ledger.reserve(frozenAt.slice(0, 10), reservedAt, 'fixture', role, 0))();
    const response = pinned(new TextEncoder().encode(responseWire));
    const transport = pin({ schema: FIXTURE_TRANSPORT_SCHEMA, pairSha256: pairPin.sha256, reservationId: attempt.id,
      reservedAt, delivery: { delayMs: 899, responseSha256: response.sha256 } });
    const pair = { pair: pairPin, response, transport };
    const decision = capture(pair);
    ledger.finish(attempt, 'response', { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 });
    return { pair, decision, attemptId: attempt.id };
  } finally { db.close(); }
}

test('replays a frozen no-model allow through close and scores the consumed veto against its sealed model cost', () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-counterfactual-fixture-'));
  try {
    const dbPath = join(dir, 'fixture-usage.sqlite');
    const { pair, decision, attemptId } = captureSelectedAttempt(dbPath);
    const snapshotSha256 = sha256Hex(readFileSync(dbPath));
    const readCost: ShadowCostReadback = scope => readShadowModelCosts(dbPath, snapshotSha256, scope.role, scope.from, scope.to);
    const usageReceipt = readShadowModelCosts(dbPath, snapshotSha256, role, frozenAt, decidedAt);
    expect(usageReceipt.attempts.map(a => [a.id, a.createdAt, a.outcome])).toEqual([[attemptId, time(100), 'response']]);
    expect(usageReceipt.costMicros).toBe('2');

    const tape = { schema: 'btc-shadow-fixture-tape-v1', synthetic: true, pairId, decidedAt, closedAt, prices: [
      { at: time(10), priceMicros: '99800000000' },
      { at: time(90), priceMicros: '99900000000' },
      { at: time(1100), priceMicros: '100000000200' },
      { at: time(1600), priceMicros: '101000000000' },
      { at: closedAt, priceMicros: '99900000200' },
    ] };
    const tapePin = pin(tape);
    // Hand labels: .015 BTC at each endpoint; gross loss 1,500,000 micros.
    // Fees of 750,000.0015 and 749,250.0015 micros round up on each leg.
    const outcome = { schema: 'btc-shadow-fixture-outcome-v1', protocolSha256, pairSha256: pairPin.sha256,
      decisionSha256: decision.sha256, tapeSha256: tapePin.sha256, pairId, decidedAt, closedAt, action: 'allow',
      entryAt: time(1100), entryNotionalMicros: '1500000003', exitNotionalMicros: '1498500003',
      entryCostMicros: '750001', exitCostMicros: '749251', afterCostPnlMicros: '-2999252' };
    const outcomePin = pin(outcome);
    const actions = { deterministic: 'allow', model: 'block', modelRecordedAt: time(999) };
    const links = { schema: 'algory-shadow-decision-links-v1', protocolSha256,
      links: [{ pairId, decidedAt, ...actions, attemptIds: [attemptId] }] };
    const row = { id: pairId, decidedAt, closedAt, ...actions, modelCostMicros: '2', usageReceiptSha256: usageReceipt.sha256,
      counterfactualRecordedAt: closedAt, afterCostPnlMicros: outcome.afterCostPnlMicros, counterfactualSha256: outcomePin.sha256 };
    const comparison = { schema: 'algory-btc-shadow-veto-v2', protocol, pairs: [row] };
    const inputs = { protocol, pair, decision, policy: policyPin, tape: tapePin, outcome: outcomePin,
      links: pin(links), comparison: pin(comparison), expectedProtocolSha256: protocolSha256, asOf: closedAt, readCost };
    const report = compare(inputs);
    expect(report).toMatchObject({
      schema: 'algory-btc-shadow-veto-report-v2', protocolSha256, asOf: closedAt,
      decisionLinksSha256: inputs.links.sha256, normalizedInputSha256: inputs.comparison.sha256,
      status: 'descriptive-only', reasons: [], graphCausalityVerified: false,
      modelCostEvidence: 'declared-pair-attempts-checked-against-sealed-ledger',
      counts: { pairs: 1, disagreements: 1, missingOutcomes: 0, missingCosts: 0, unavailable: 0, foregoneWinners: 0, avoidedLosers: 1 },
      economics: { deterministicPnlMicros: '-2999252', modelPnlBeforeProviderCostMicros: '0', modelCostMicros: '2',
        incrementalNetPnlMicros: '2999250', foregoneProfitMicros: '0', avoidedLossMicros: '2999252' },
      authority: { paperActivation: false, liveExecution: false, promotion: false },
    });
    const { reportSha256, ...body } = report;
    expect(reportSha256).toBe(pin(body).sha256);

    const changedRow = (updates: Partial<typeof row>) => pin({ ...comparison, pairs: [{ ...row, ...updates }] });
    const changedClaim = (updates: Partial<typeof outcome>) => {
      const claim = { ...outcome, ...updates };
      const claimedPin = pin(claim);
      return { outcome: claimedPin, comparison: changedRow({ counterfactualSha256: claimedPin.sha256,
        afterCostPnlMicros: claim.afterCostPnlMicros }) };
    };
    const tamper = changedClaim({ afterCostPnlMicros: '-2999251' });
    let refusal = '';
    try { compare({ ...inputs, ...tamper }); } catch (err) { refusal = (err as Error).message; }
    expect(refusal).toMatch(/outcome differs from price replay/);
    expect(() => compare({ ...inputs, ...changedClaim({ pairId: 'other' }) })).toThrow();
    expect(() => compare({ ...inputs, ...changedClaim({ closedAt: time(1999) }) })).toThrow();
    expect(() => compare({ ...inputs, comparison: changedRow({ afterCostPnlMicros: '-2999251' }) })).toThrow();
    expect(() => compare({ ...inputs, comparison: changedRow({ modelCostMicros: '1' }) })).toThrow();
    // Re-pin the tape, claim and comparator so only the deterministic signal disagrees.
    const fallingTape = pin({ ...tape, prices: [{ ...tape.prices[0], priceMicros: '99950000000' }, ...tape.prices.slice(1)] });
    expect(() => compare({ ...inputs, tape: fallingTape, ...changedClaim({ tapeSha256: fallingTape.sha256 }) })).toThrow();

    // Equal timestamps cannot prove that the signal was available before dispatch.
    const simultaneous = pin({ ...tape, prices: tape.prices.map((tick, i) =>
      i === 1 ? { ...tick, at: time(100) } : tick) });
    expect(() => compare({ ...inputs, tape: simultaneous, ...changedClaim({ tapeSha256: simultaneous.sha256 }) }))
      .toThrow('Missing causal signal');

    const receiptPath = process.env.ALGORY_SHADOW_COUNTERFACTUAL_RECEIPT;
    if (receiptPath) {
      const receipt = { fixtureOnly: true, policy, protocol, protocolSha256, pair: decode(pairPin), tape,
        decision: decode(decision), outcome, report, refusal, comparison, transport: decode(pair.transport), responseWire,
        links, usageReceipt, noModelRule: NO_MODEL_RULE,
        tamperedOutcome: decode(tamper.outcome), tamperedComparison: decode(tamper.comparison) };
      writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('charges a veto for the foregone after-cost winner as well as both model calls', () => {
  // Keep the original loss tape and protocol byte-identical. Pin the two ordered
  // paths separately from the outcome claims, before either simulated dispatch.
  const cases = [
    { offset: 0, id: pairId, exitPrice: '99900000200', exitNotional: '1498500003',
      exitCost: '749251', pnl: '-2999252', tokens: 2 },
    { offset: 2000, id: 'veto-winner', exitPrice: '100400000200', exitNotional: '1506000003',
      exitCost: '753001', pnl: '4496998', tokens: 5 },
  ];
  const tapes = cases.map(({ offset, id, exitPrice }) => ({
    schema: 'btc-shadow-fixture-tape-v1', synthetic: true, pairId: id, decidedAt: time(offset + 1000),
    closedAt: time(offset + 2000), prices: [
      { at: time(offset + 10), priceMicros: '99800000000' }, { at: time(offset + 90), priceMicros: '99900000000' },
      { at: time(offset + 1100), priceMicros: '100000000200' }, { at: time(offset + 1600), priceMicros: '101000000000' },
      { at: time(offset + 2000), priceMicros: exitPrice },
    ],
  }));
  const frozenPaths = { protocolSha256, tapeSha256: tapes.map(t => pin(t).sha256) };
  const pathsPin = pin(frozenPaths);
  expect(pathsPin.sha256).toBe('c610d2332bb0d8672052bebf8811ccf11ba6e675708d600e3c55fa5bd6d7e57b');
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-paired-paths-'));
  try {
    const dbPath = join(dir, 'fixture.sqlite');
    const db = new Database(dbPath, { create: true });
    const captures = (() => {
      try {
        const ledger = new AgentUsageLedger(db, JSON.stringify({ version: 'fixture-v1', dailyMicros: 100,
          models: { fixture: { inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000,
            cachedMicrosPerMillion: 0, reserveMicros: 10 } } }));
        return cases.map(({ offset, id, tokens }, i) => {
          const reservedAt = time(offset + 100);
          const attempt = db.transaction(() => ledger.reserve(frozenAt.slice(0, 10), reservedAt, 'fixture', role, i))();
          const pair = pin({ schema: FIXTURE_PAIR_SCHEMA, protocolSha256, pairId: id,
            decidedAt: tapes[i].decidedAt, deterministic: 'allow' });
          const response = pinned(new TextEncoder().encode(responseWire));
          const transport = pin({ schema: FIXTURE_TRANSPORT_SCHEMA, pairSha256: pair.sha256, reservationId: attempt.id,
            reservedAt, delivery: { delayMs: 899, responseSha256: response.sha256 } });
          const evidence = { pair, response, transport };
          const decision = capture(evidence);
          ledger.finish(attempt, 'response', { promptTokenCount: 1, candidatesTokenCount: tokens - 1, totalTokenCount: tokens });
          return { evidence, decision, attemptId: attempt.id };
        });
      } finally { db.close(); }
    })();
    const snapshot = sha256Hex(readFileSync(dbPath));
    const readCost: ShadowCostReadback = scope => readShadowModelCosts(dbPath, snapshot, scope.role, scope.from, scope.to);
    const records = cases.map((c, i) => {
      const { evidence, decision } = captures[i];
      const { decidedAt, closedAt } = tapes[i];
      const usageReceipt = readShadowModelCosts(dbPath, snapshot, role, i ? tapes[i - 1].decidedAt : frozenAt, decidedAt);
      expect(usageReceipt.costMicros).toBe(String(c.tokens));
      return { pair: decode(evidence.pair), decision: decode(decision), tape: tapes[i], transport: decode(evidence.transport),
        responseWire, usageReceipt, outcome: { schema: 'btc-shadow-fixture-outcome-v1', protocolSha256,
          pairSha256: evidence.pair.sha256, decisionSha256: decision.sha256, tapeSha256: frozenPaths.tapeSha256[i],
          pairId: c.id, decidedAt, closedAt, action: 'allow', entryAt: time(c.offset + 1100),
          entryNotionalMicros: '1500000003', exitNotionalMicros: c.exitNotional, entryCostMicros: '750001',
          exitCostMicros: c.exitCost, afterCostPnlMicros: c.pnl } };
    });
    const decisions = records.map((r, i) => ({ pair: captures[i].evidence, decision: captures[i].decision,
      tape: pin(r.tape), outcome: pin(r.outcome) }));
    const links = { schema: 'algory-shadow-decision-links-v1', protocolSha256, links: records.map((r, i) => ({
      pairId: r.pair.pairId, decidedAt: r.pair.decidedAt, deterministic: 'allow', model: 'block',
      modelRecordedAt: r.decision.observedCompletedAt, attemptIds: [captures[i].attemptId],
    })) };
    const comparison = { schema: 'algory-btc-shadow-veto-v2', protocol, pairs: records.map((r, i) => ({
      id: r.pair.pairId, decidedAt: r.pair.decidedAt, closedAt: r.tape.closedAt, deterministic: 'allow', model: 'block',
      modelRecordedAt: r.decision.observedCompletedAt, modelCostMicros: r.usageReceipt.costMicros,
      usageReceiptSha256: r.usageReceipt.sha256, counterfactualRecordedAt: r.tape.closedAt,
      afterCostPnlMicros: r.outcome.afterCostPnlMicros, counterfactualSha256: decisions[i].outcome.sha256,
    })) };
    const inputs = { protocol, expectedProtocolSha256: protocolSha256, policy: policyPin, decisions,
      frozenPaths: pathsPin, comparison: pin(comparison), links: pin(links), asOf: tapes[1].closedAt, readCost };
    const report = compareShadowCounterfactualBatchFixture(inputs);
    expect(report).toMatchObject({ status: 'descriptive-only', graphCausalityVerified: false,
      counts: { pairs: 2, disagreements: 2, foregoneWinners: 1, avoidedLosers: 1, missingOutcomes: 0, missingCosts: 0 },
      economics: { deterministicPnlMicros: '1497746', modelPnlBeforeProviderCostMicros: '0',
        modelCostMicros: '7', incrementalNetPnlMicros: '-1497753', foregoneProfitMicros: '4496998', avoidedLossMicros: '2999252' },
      authority: { paperActivation: false, liveExecution: false, promotion: false } });
    function refusal(changes: Partial<typeof inputs>) {
      try { compareShadowCounterfactualBatchFixture({ ...inputs, ...changes }); }
      catch (error) { return (error as Error).message; }
      throw new Error('Expected the altered pair fixture to be refused');
    }
    const alterWinner = (changes: Partial<typeof comparison.pairs[number]>) =>
      pin({ ...comparison, pairs: [comparison.pairs[0], { ...comparison.pairs[1], ...changes }] });
    const neutral = pin({ ...records[1].outcome, afterCostPnlMicros: '0' });
    const refusals = {
      erasedWinner: refusal({ decisions: [decisions[0], { ...decisions[1], outcome: neutral }],
        comparison: alterWinner({ counterfactualSha256: neutral.sha256, afterCostPnlMicros: '0' }) }),
      omittedSecondCost: refusal({ comparison: alterWinner({ modelCostMicros: '0' }) }),
      substitutedTape: refusal({ decisions: [decisions[0], { ...decisions[1], tape: decisions[0].tape }] }),
    };
    expect(refusals.erasedWinner).toMatch(/outcome differs from price replay/);
    const path = process.env.ALGORY_SHADOW_PAIRED_PATHS_RECEIPT;
    if (path) writeFileSync(path, JSON.stringify({ schema: 'btc-shadow-paired-paths-fixture-v1', noModelRule: NO_MODEL_RULE,
      policy, protocol, protocolSha256, frozenPaths, frozenPathsSha256: pathsPin.sha256,
      decisions: records, comparison, links, report, refusals }, null, 2) + '\n', { flag: 'wx' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
