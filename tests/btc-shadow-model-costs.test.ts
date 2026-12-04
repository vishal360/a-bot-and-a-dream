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

test('shadow economics reconciles charges and the frozen conversion to a sealed SQLite snapshot', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-shadow-cost-linkage-'));
  try {
    const path = join(root, 'snapshot.sqlite');
    const db = new Database(path, { create: true });
    try {
      const ledger = new AgentUsageLedger(db, policy);
      const reservation = db.transaction(() => ledger.reserve(day, stamp, 'fixture-model', role, 0))();
      ledger.finish(reservation, 'response', metadata);
    } finally { db.close(); }
    const snapshotSha256 = digestFile(path).sha256;
    const receipt = readShadowModelCosts(path, snapshotSha256, role, from, to);
    const closedAt = '2026-01-01T02:00:00.000Z', asOf = '2026-01-01T03:00:00.000Z';
    const protocol = { candidateSha256: '1'.repeat(64), evaluatorPlanSha256: '2'.repeat(64), frozenAt: from, minimumPairs: 1, minimumDisagreements: 1,
      modelCostPolicy: { role, quoteNumerator: '1', quoteDenominator: '4' } };
    const pair = { id: 'only-pair', deterministic: 'block', model: 'allow', decidedAt: to, closedAt, modelRecordedAt: stamp,
      afterCostPnlMicros: '100', counterfactualRecordedAt: closedAt, counterfactualSha256: '3'.repeat(64), modelCostMicros: '5', usageReceiptSha256: receipt.sha256 };
    const input = { schema: 'algory-btc-shadow-veto-v1', protocol, pairs: [pair] };
    const bundle = join(root, 'comparison.json');
    const save = () => { const bytes = canonicalBytes(input); writeFileSync(bundle, bytes); return sha256Hex(bytes); };
    const protocolSha256 = sha256Hex(canonicalBytes(protocol));
    const read = (pin: string, ledger?: { path: string; sha256: string }) => readBtcShadowVeto(bundle, pin, protocolSha256, asOf, ledger);
    const ledger = { path, sha256: snapshotSha256 };
    const inputPin = save();
    expect(read(inputPin, ledger)).toMatchObject({ modelCostEvidence: 'sealed-ledger-readback', status: 'descriptive-only',
      economics: { modelCostMicros: '5', incrementalNetPnlMicros: '95' } });
    const cli = Bun.spawnSync([process.execPath, resolve('scripts/btc-shadow-veto.ts'), bundle, inputPin, protocolSha256, asOf,
      '--ledger', path, snapshotSha256]);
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
