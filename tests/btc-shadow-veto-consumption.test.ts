import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentUsageLedger } from '../src/agent-usage';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';
import { readShadowModelCosts } from '../scripts/btc-shadow-model-costs';
import { readBtcShadowVeto } from '../scripts/btc-shadow-veto';

import {
  FIXTURE_PAIR_SCHEMA, FIXTURE_TRANSPORT_SCHEMA, captureBtcShadowVetoConsumptionFixture as capture,
  replayBtcShadowVetoConsumptionFixture as replay, type FixtureEvidence, type FixturePin,
} from '../src/btc-shadow-veto-consumption-fixture';

const frozenAt = '2026-01-01T00:00:00.000Z';
const time = (ms: number) => new Date(Date.parse(frozenAt) + ms).toISOString();
const role = 'shadow-consumption-fixture';
const protocol = {
  candidateSha256: sha256Hex('synthetic-candidate'), evaluatorPlanSha256: sha256Hex('synthetic-plan'),
  frozenAt, minimumPairs: 2, minimumDisagreements: 1,
  modelCostPolicy: { role, usageBinding: 'pinned-pair-attempts-v1', quoteNumerator: '1', quoteDenominator: '1' },
};
const protocolSha256 = sha256Hex(canonicalBytes(protocol));
const policy = JSON.stringify({ version: 'fixture-v1', dailyMicros: 100, models: { fixture: {
  inputMicrosPerMillion: 1_000_000, cachedMicrosPerMillion: 0, outputMicrosPerMillion: 1_000_000, reserveMicros: 10,
} } });

function persist(dir: string, name: string, bytes: Uint8Array) {
  const path = join(dir, name);
  writeFileSync(path, bytes, { flag: 'wx' });
  return { path, sha256: sha256Hex(bytes) };
}


const pinned = (bytes: Uint8Array): FixturePin => ({ bytes, sha256: sha256Hex(bytes) });
const pinJson = (value: unknown) => pinned(canonicalBytes(value));
const wire = (body: string) => pinned(new TextEncoder().encode(body));
const decode = (pin: FixturePin) => JSON.parse(new TextDecoder().decode(pin.bytes));
const block = wire('{ "action": "block" }\n');
const allow = wire('{"action":"allow"}');

function pairInput(id: string, decidedAt: string, deterministic: 'allow' | 'block') {
  return pinJson({ schema: FIXTURE_PAIR_SCHEMA, protocolSha256, pairId: id, decidedAt, deterministic });
}

function delivery(pair: FixturePin, reservationId: string, reservedAt: string,
    response: FixturePin | null, delayMs: number): FixtureEvidence {
  const transport = pinJson({ schema: FIXTURE_TRANSPORT_SCHEMA, pairSha256: pair.sha256, reservationId, reservedAt,
    delivery: response === null ? null : { delayMs, responseSha256: response.sha256 } });
  return { pair, transport, response };
}

function refuses(fn: () => unknown, reason: RegExp) {
  let error = '';
  try { fn(); } catch (caught) { error = (caught as Error).message; }
  expect(error).toMatch(reason);
  return error;
}

test('replays the selected response and deterministic fallback against the same charged attempts', () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-veto-consumption-'));
  try {
    // Freeze both no-model actions before any synthetic attempt. Keep the producer's
    // chosen reservation separate from the ledger's later chronological listing.
    const firstPair = pairInput('veto', time(1000), 'allow');
    const nextPair = pairInput('fallback', time(3000), 'allow');
    const dbPath = join(dir, 'usage.sqlite');
    const db = new Database(dbPath, { create: true });
    let veto: FixtureEvidence, unusedReply: FixtureEvidence, fallback: FixtureEvidence;
    let vetoRecord: FixturePin, fallbackRecord: FixturePin;
    let vetoAttempts: string[], fallbackAttempts: string[];
    try {
      const ledger = new AgentUsageLedger(db, policy);
      const reserve = (ms: number, used: number) => db.transaction(() =>
        ledger.reserve(frozenAt.slice(0, 10), time(ms), 'fixture', role, used))();
      const metadata = { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 };
      const unused = reserve(50, 0);
      unusedReply = delivery(firstPair, unused.id, time(50), allow, 25);
      ledger.finish(unused, 'response', metadata);
      const selected = reserve(100, 1);
      vetoAttempts = [unused.id, selected.id];
      veto = delivery(firstPair, selected.id, time(100), block, 899);
      vetoRecord = capture(veto); // 999 ms: one millisecond before the decision.
      ledger.finish(selected, 'response', metadata);
      const failed = reserve(2100, 2);
      fallbackAttempts = [failed.id];
      fallback = delivery(nextPair, failed.id, time(2100), null, 0);
      fallbackRecord = capture(fallback);
      ledger.finish(failed, 'transport-error');
    } finally { db.close(); }

    // Reopen the exact persisted bytes, always supplying the capture-time pins.
    const reopen = (name: string, p: FixturePin) => {
      const file = persist(dir, name, p.bytes);
      return { bytes: readFileSync(file.path), sha256: p.sha256 };
    };
    const reopenEvidence = (name: string, e: FixtureEvidence): FixtureEvidence => ({
      pair: reopen(name + '-pair.json', e.pair), transport: reopen(name + '-transport.json', e.transport),
      response: e.response && reopen(name + '-response.json', e.response),
    });
    const original = replay(reopenEvidence('veto', veto), reopen('veto-record.json', vetoRecord));
    const noAnswer = replay(reopenEvidence('fallback', fallback), reopen('fallback-record.json', fallbackRecord));
    expect(original).toMatchObject({ pairId: 'veto', model: 'block', effectiveAction: 'block',
      modelRecordedAt: time(999), consumedResponseSha256: block.sha256, reservationId: vetoAttempts[1] });
    expect(noAnswer).toMatchObject({ pairId: 'fallback', model: 'unavailable', effectiveAction: 'allow',
      consumedResponseSha256: null, modelRecordedAt: null, reservationId: fallbackAttempts[0] });

    const ledgerPin = { path: dbPath, sha256: sha256Hex(readFileSync(dbPath)) };
    function cost(from: string, to: string) { return readShadowModelCosts(dbPath, ledgerPin.sha256, role, from, to); }
    const costs = [cost(frozenAt, original.decidedAt), cost(original.decidedAt, noAnswer.decidedAt)];
    expect(costs.map(c => c.attempts.map(a => a.id))).toEqual([vetoAttempts, fallbackAttempts]);
    expect(costs.map(c => c.costMicros)).toEqual(['4', null]);
    expect(costs[0].attempts.find(a => a.id === original.reservationId)).toMatchObject({
      outcome: 'response', createdAt: original.reservedAt,
    });
    expect(original.protocolSha256).toBe(protocolSha256);
    const links = [original, noAnswer].map((r, i) => ({ pairId: r.pairId, decidedAt: r.decidedAt,
      deterministic: r.deterministic, model: r.model, modelRecordedAt: r.modelRecordedAt,
      attemptIds: i === 0 ? vetoAttempts : fallbackAttempts }));
    const pairs = links.map(({ pairId, attemptIds: _attempts, ...actions }, i) => ({
      id: pairId, ...actions, closedAt: time(i === 0 ? 2000 : 4000), usageReceiptSha256: costs[i].sha256,
      modelCostMicros: costs[i].costMicros, afterCostPnlMicros: null, counterfactualRecordedAt: null, counterfactualSha256: null,
    }));
    const bundle = persist(dir, 'comparison.json', canonicalBytes({ schema: 'algory-btc-shadow-veto-v2', protocol, pairs }));
    const linkFile = persist(dir, 'links.json', canonicalBytes({ schema: 'algory-shadow-decision-links-v1', protocolSha256, links }));
    const summary = readBtcShadowVeto(bundle.path, bundle.sha256, protocolSha256, time(4000), ledgerPin, linkFile);
    expect(summary).toMatchObject({ graphCausalityVerified: false, economics: null,
      counts: { pairs: 2, disagreements: 1, unavailable: 1 }, status: 'unmeasurable' });

    const wrongReservation = refuses(() => replay(unusedReply, vetoRecord), /identity mismatch/);
    const sub = refuses(() => replay({ ...veto, response: unusedReply.response }, vetoRecord), /delivery evidence/);
    // Even with new transport, body and decision digests, an allow message cannot explain a block.
    const changed = delivery(firstPair, original.reservationId, time(100), allow, 899);
    const rehashedSubstitution = pinJson({ ...decode(vetoRecord), transportSha256: changed.transport.sha256,
      consumedResponseSha256: allow.sha256 });
    const wrongAction = refuses(() => replay(changed, rehashedSubstitution), /consumed response/);
    // Ordinary parsing still returns 'block'; the response digest must bind the exact wire bytes.
    const whitespace = refuses(() => replay({ ...veto, response: wire('{"action":"block"}') }, vetoRecord), /delivery evidence/);
    const late = delivery(firstPair, original.reservationId, time(100), block, 901);
    const rehashedLate = pinJson({ ...decode(vetoRecord), transportSha256: late.transport.sha256, observedCompletedAt: time(1001) });
    const afterDeadline = refuses(() => replay(late, rehashedLate), /consumed response/);
    expect(replay(late, capture(late))).toMatchObject({ model: 'unavailable', effectiveAction: 'allow', consumedResponseSha256: null });
    const onTime = delivery(firstPair, original.reservationId, time(100), block, 900);
    expect(replay(onTime, capture(onTime)).modelRecordedAt).toBe(time(1000));
    const forgedFallback = pinJson({ ...decode(fallbackRecord), effectiveAction: 'block' });
    const wrongFallback = refuses(() => replay(fallback, forgedFallback), /fallback/);

    const evidence = { fixtureOnly: true, protocolSha256,
      inputs: { pair: decode(veto.pair), transport: decode(veto.transport), unselectedTransport: decode(unusedReply.transport),
        lateTransport: decode(late.transport), fallbackPair: decode(fallback.pair), fallbackTransport: decode(fallback.transport) },
      responses: { selectedWire: new TextDecoder().decode(block.bytes), substitutedWire: new TextDecoder().decode(allow.bytes) },
      consumption: decode(vetoRecord), consumptionSha256: vetoRecord.sha256, fallback: decode(fallbackRecord),
      fallbackSha256: fallbackRecord.sha256, lateClaim: decode(rehashedLate), lateClaimSha256: rehashedLate.sha256,
      refusals: { substituted: sub, wrongReservation, rehashedAllowClaimingBlock: wrongAction, sameActionDifferentBytes: whitespace, late: afterDeadline, forgedFallback: wrongFallback },
      chargedAttempts: links.map(l => l.attemptIds), estimatedMicros: costs.map(c => c.costMicros),
      comparator: { reportSha256: summary.reportSha256, status: summary.status, graphCausalityVerified: summary.graphCausalityVerified,
        economics: summary.economics, authority: summary.authority } };
    const receiptFile = process.env.ALGORY_SHADOW_CONSUMPTION_RECEIPT;
    if (receiptFile) writeFileSync(receiptFile, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
