import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AgentUsageLedger, exportShadowModelCosts } from '../src/agent-usage';
import { digestFile } from '../src/backup-verification';
import { readShadowModelCosts } from '../scripts/btc-shadow-model-costs';
import { readBtcShadowVeto } from '../scripts/btc-shadow-veto';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';

const from = '2026-01-01T00:00:00.000Z', to = '2026-01-01T01:00:00.000Z';
const stamp = '2026-01-01T00:30:00.000Z', day = '2026-01-01', role = 'shadow-window';
const policy = JSON.stringify({ version: 'fixture-v1', dailyMicros: 2000, models: { 'fixture-model': {
  inputMicrosPerMillion: 1_000_000, cachedMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000, reserveMicros: 100,
} } });
const metadata = { promptTokenCount: 10, totalTokenCount: 15, cachedContentTokenCount: 4, candidatesTokenCount: 3, thoughtsTokenCount: 2 };

test('reads every attempted request in a sealed role window and leaves unresolved pricing unknown', () => {
  const db = new Database(':memory:');
  try {
    const ledger = new AgentUsageLedger(db, policy);
    const attempts = db.transaction(() => [ledger.reserve(day, from, 'fixture-model', role, 0),
      ledger.reserve(day, stamp, 'fixture-model', 'other', 1), ledger.reserve(day, to, 'fixture-model', role, 2),
      ledger.reserve(day, stamp, 'fixture-model', role, 3)])();
    for (const attempt of attempts.slice(0, 3)) ledger.finish(attempt, 'response', metadata);
    ledger.finish(attempts[3], 'transport-error');
    const scope = { role, from, to, snapshotSha256: 'a'.repeat(64) };
    const receipt = exportShadowModelCosts(db, scope);
    expect(receipt.attempts.map(a => a.id)).toEqual([attempts[0].id, attempts[3].id]);
    expect(receipt.attempts.map(a => a.estimatedMicros)).toEqual([18, null]);
    expect(receipt).toMatchObject({ currency: 'USD', unpriced: 1, costMicros: null, billedCostVerified: false });
    expect(exportShadowModelCosts(db, { ...scope, role: 'never-used' })).toMatchObject({ attempts: [], unpriced: 0, costMicros: null });
    db.query('UPDATE agent_model_attempts SET estimated_micros=17 WHERE id=?').run(attempts[0].id);
    expect(() => exportShadowModelCosts(db, scope)).toThrow('does not match');
  } finally { db.close(); }
});

test('cost fixture matches an exact stand-alone database snapshot opened read-only', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-shadow-cost-'));
  try {
    const path = join(root, 'snapshot.sqlite');
    const db = new Database(path, { create: true });
    try {
      const ledger = new AgentUsageLedger(db, policy);
      const reservation = db.transaction(() => ledger.reserve(day, stamp, 'fixture-model', role, 0))();
      ledger.finish(reservation, 'response', metadata);
    } finally { db.close(); }
    const before = digestFile(path).sha256;
    const receipt = readShadowModelCosts(path, before, role, from, to);
    expect(receipt).toMatchObject({ costMicros: '18', unpriced: 0 });
    expect(digestFile(path).sha256).toBe(before);
    expect(() => readShadowModelCosts(path, '0'.repeat(64), role, from, to)).toThrow('independent pin');
    writeFileSync(path + '-wal', 'fixture');
    expect(() => readShadowModelCosts(path, before, role, from, to)).toThrow('journal sidecars');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function saveJson(file: string, value: unknown) {
  const bytes = canonicalBytes(value);
  writeFileSync(file, bytes);
  return sha256Hex(bytes);
}

function createPairedFixture(root: string) {
  const path = join(root, 'snapshot.sqlite');
  const nextDecision = '2026-01-04T01:00:00.000Z', nextClose = '2026-01-04T02:00:00.000Z';
  const nextAnswer = '2026-01-04T00:30:00.000Z';
  // Capture fixture reservations at dispatch, independently of the later window query.
  const firstIds: string[] = [], nextIds: string[] = [], failedIds: string[] = [];
  const db = new Database(path, { create: true });
  try {
    const ledger = new AgentUsageLedger(db, policy);
    db.transaction(() => {
      for (const [createdAt, used, captured] of [[stamp, 0, firstIds], [to, 1, nextIds], [nextAnswer, 0, nextIds]] as const) {
        const reservation = ledger.reserve(createdAt.slice(0, 10), createdAt, 'fixture-model', role, used);
        captured.push(reservation.id);
        ledger.finish(reservation, 'response', metadata);
      }
      const failed = ledger.reserve(nextDecision.slice(0, 10), nextDecision, 'fixture-model', role, 1);
      failedIds.push(failed.id);
      ledger.finish(failed, 'transport-error');
    })();
  } finally { db.close(); }
  const snapshotSha256 = digestFile(path).sha256;
  const receipt = readShadowModelCosts(path, snapshotSha256, role, from, to);
  const closedAt = '2026-01-01T02:00:00.000Z', asOf = nextClose;
  const nextReceipt = readShadowModelCosts(path, snapshotSha256, role, to, nextDecision);
  expect(receipt.attempts.map(attempt => attempt.createdAt)).toEqual([stamp]);
  expect(nextReceipt.attempts.map(attempt => attempt.createdAt)).toEqual([to, nextAnswer]);
  const protocol = { candidateSha256: '1'.repeat(64), evaluatorPlanSha256: '2'.repeat(64), frozenAt: from, minimumPairs: 1, minimumDisagreements: 1,
    modelCostPolicy: { role, quoteNumerator: '1', quoteDenominator: '4' } };
  const pair = { id: 'first-pair', deterministic: 'block', model: 'allow', decidedAt: to, closedAt, modelRecordedAt: stamp,
    afterCostPnlMicros: '100', counterfactualRecordedAt: closedAt, counterfactualSha256: '3'.repeat(64), modelCostMicros: '5', usageReceiptSha256: receipt.sha256 };
  const nextPair = { ...pair, id: 'next-pair', decidedAt: nextDecision, closedAt: nextClose, modelRecordedAt: nextAnswer,
    counterfactualRecordedAt: nextClose, counterfactualSha256: '6'.repeat(64), modelCostMicros: '9', usageReceiptSha256: nextReceipt.sha256 };
  const bundle = join(root, 'comparison.json');
  const ledger = { path, sha256: snapshotSha256 };
  return { bundle, ledger, pair, nextPair, protocol, asOf, nextDecision, firstIds, nextIds, failedIds };
}

test('multi-day shadow economics charges the decision boundary once and converts each pair total once', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-shadow-cost-linkage-'));
  try {
    const { bundle, ledger, pair, nextPair, protocol, asOf } = createPairedFixture(root);
    const input = { schema: 'algory-btc-shadow-veto-v1', protocol, pairs: [pair, nextPair] };
    const save = () => saveJson(bundle, input);
    const protocolSha256 = sha256Hex(canonicalBytes(protocol));
    const read = (pin: string, ledger?: { path: string; sha256: string }) => readBtcShadowVeto(bundle, pin, protocolSha256, asOf, ledger);
    const inputPin = save();
    expect(read(inputPin, ledger)).toMatchObject({ modelCostEvidence: 'sealed-ledger-readback', status: 'descriptive-only',
      economics: { modelCostMicros: '14', incrementalNetPnlMicros: '186' } });
    const cli = Bun.spawnSync([process.execPath, resolve('scripts/btc-shadow-veto.ts'), bundle, inputPin, protocolSha256, asOf,
      '--ledger', ledger.path, ledger.sha256]);
    expect(cli.exitCode).toBe(3);
    expect(JSON.parse(cli.stdout.toString())).toMatchObject({ modelCostEvidence: 'sealed-ledger-readback', authority: { promotion: false } });
    expect(() => read(inputPin)).toThrow('must be supplied together');
    const substituted = { ...ledger, sha256: '0'.repeat(64) };
    expect(() => read(inputPin, substituted)).toThrow('independent pin');
    pair.modelCostMicros = '4';
    expect(() => read(save(), ledger)).toThrow('differs from sealed ledger');
    pair.modelCostMicros = '5';
    pair.usageReceiptSha256 = '4'.repeat(64);
    expect(() => read(save(), ledger)).toThrow('differs from sealed ledger');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('replays explicitly captured reservation links and refuses incomplete or substituted evidence', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-decision-link-replay-'));
  try {
    const { bundle, ledger, pair, nextPair, protocol, asOf, nextDecision, firstIds, nextIds, failedIds } = createPairedFixture(root);
    const boundProtocol = { ...protocol, modelCostPolicy: { ...protocol.modelCostPolicy, usageBinding: 'pinned-pair-attempts-v1' } };
    const boundPin = sha256Hex(canonicalBytes(boundProtocol));
    const linkedInput = { schema: 'algory-btc-shadow-veto-v2', protocol: boundProtocol, pairs: [pair, nextPair] };
    const capture = (row: typeof pair, attemptIds: string[]) => ({ pairId: row.id, decidedAt: row.decidedAt,
      deterministic: row.deterministic, model: row.model, modelRecordedAt: row.modelRecordedAt, attemptIds });
    const links = { schema: 'algory-shadow-decision-links-v1', protocolSha256: boundPin,
      links: [capture(pair, firstIds), capture(nextPair, nextIds)] };
    const linkFile = join(root, 'decision-links.json');
    const linkPin = saveJson(linkFile, links);
    const inputPin = saveJson(bundle, linkedInput);
    const boundArgs = [process.execPath, resolve('scripts/btc-shadow-veto.ts'), bundle, inputPin,
      boundPin, asOf, '--ledger', ledger.path, ledger.sha256];
    const replay = () => Bun.spawnSync([...boundArgs, '--decision-links', linkFile, linkPin]);
    const result = replay();
    expect(result.exitCode).toBe(3);
    expect(JSON.parse(result.stdout.toString())).toMatchObject({ schema: 'algory-btc-shadow-veto-report-v2',
      modelCostEvidence: 'declared-pair-attempts-checked-against-sealed-ledger', graphCausalityVerified: false, decisionLinksSha256: linkPin, economics: { modelCostMicros: '14', incrementalNetPnlMicros: '186' } });
    expect(replay().stdout.toString()).toBe(result.stdout.toString());
    expect(Bun.spawnSync(boundArgs).exitCode).toBe(64);

    const verify = (manifest: unknown) => readBtcShadowVeto(bundle, inputPin, boundPin, asOf, ledger,
      { path: linkFile, sha256: saveJson(linkFile, manifest) });
    expect(() => verify({ ...links, protocolSha256: sha256Hex(canonicalBytes(protocol)) })).toThrow('links envelope');
    expect(() => verify({ ...links, links: links.links.slice(1) })).toThrow('links envelope');
    for (const defect of [{ model: 'block' }, { pairId: pair.id }, { attemptIds: [firstIds[0], nextIds[1]] },
      { attemptIds: [nextIds[0], nextIds[0]] }, { attemptIds: nextIds.slice(1) }]) {
      expect(() => verify({ ...links, links: [links.links[0], { ...links.links[1], ...defect }] })).toThrow();
    }
    expect(replay().exitCode).toBe(64); // independently retained link pin no longer matches the file

    // Matching declarations cannot explain an answer recorded before its final attempt started.
    const early = { ...nextPair, modelRecordedAt: to };
    const earlyPin = saveJson(bundle, { ...linkedInput, pairs: [pair, early] });
    const earlyLinks = { ...links, links: [links.links[0], capture(early, nextIds)] };
    expect(() => readBtcShadowVeto(bundle, earlyPin, boundPin, asOf, ledger,
      { path: linkFile, sha256: saveJson(linkFile, earlyLinks) })).toThrow('linked attempt');

    const thirdDecision = '2026-01-04T03:00:00.000Z', thirdClose = '2026-01-04T04:00:00.000Z';
    const unknownReceipt = readShadowModelCosts(ledger.path, ledger.sha256, role, nextDecision, thirdDecision);
    const thirdPair = { ...nextPair, id: 'fallback', decidedAt: thirdDecision, closedAt: thirdClose, model: 'unavailable',
      modelRecordedAt: null, counterfactualRecordedAt: thirdClose, modelCostMicros: null, usageReceiptSha256: unknownReceipt.sha256 };
    const three = { ...linkedInput, pairs: [...linkedInput.pairs, thirdPair] };
    const fallback = { ...links.links[1], pairId: thirdPair.id, decidedAt: thirdDecision, modelRecordedAt: null,
      model: 'unavailable', attemptIds: failedIds };
    const fallbackLinks = { path: linkFile, sha256: saveJson(linkFile, { ...links, links: [...links.links, fallback] }) };
    const readFallback = () => readBtcShadowVeto(bundle, saveJson(bundle, three), boundPin, thirdClose, ledger, fallbackLinks);
    expect(readFallback()).toMatchObject({ status: 'unmeasurable', reasons: ['missing-model-costs'], economics: null });
    const claimed = { ...thirdPair, model: 'block', modelRecordedAt: nextDecision };
    const claimedPin = saveJson(bundle, { ...three, pairs: [...linkedInput.pairs, claimed] });
    const claimedLinks = { ...links, links: [...links.links, { ...fallback, model: claimed.model, modelRecordedAt: nextDecision }] };
    expect(() => readBtcShadowVeto(bundle, claimedPin, boundPin, thirdClose, ledger,
      { path: linkFile, sha256: saveJson(linkFile, claimedLinks) })).toThrow('No linked response');
    saveJson(linkFile, { ...links, links: [...links.links, fallback] });
    thirdPair.usageReceiptSha256 = '0'.repeat(64);
    expect(readFallback).toThrow('differs from sealed ledger');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
