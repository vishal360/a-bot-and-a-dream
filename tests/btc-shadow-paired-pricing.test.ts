import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readShadowModelCosts } from '../scripts/btc-shadow-model-costs';
import { readBtcShadowVeto } from '../scripts/btc-shadow-veto';
import { AgentUsageLedger } from '../src/agent-usage';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';

const role = 'shadow-paired-pricing', model = 'fixture-standard', otherModel = 'fixture-premium';
const standard = { inputMicrosPerMillion: 1_000_000, cachedMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000, reserveMicros: 100 };
const premium = { inputMicrosPerMillion: 3_000_000, cachedMicrosPerMillion: 750_000, outputMicrosPerMillion: 4_000_000, reserveMicros: 200 };
const policy = { version: 'fixture-v1', dailyMicros: 1000, models: { [model]: standard, [otherModel]: premium } };
const frozenAt = '2026-01-01T00:00:00.000Z', createdAt = '2026-01-01T00:01:00.000Z';
const modelRecordedAt = '2026-01-01T00:02:00.000Z', decidedAt = '2026-01-01T00:03:00.000Z', closedAt = '2026-01-01T00:04:00.000Z';
const hash = (value: unknown) => sha256Hex(canonicalBytes(value));
type FilePin = { file: string; sha256: string };

test('file-backed v2 checks the linked attempt against independent dispatch pricing before reporting paired net', () => {
  const retained = process.env.ALGORY_SHADOW_PAIRED_PRICING_DIR;
  const root = retained ? resolve(retained) : mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-shadow-paired-pricing-'));
  if (retained) mkdirSync(root);
  function save(file: string, value: unknown): FilePin {
    const bytes = canonicalBytes(value);
    writeFileSync(join(root, file), bytes, { flag: 'wx' });
    return { file, sha256: sha256Hex(bytes) };
  }
  const locate = (pin: FilePin) => ({ path: join(root, pin.file), sha256: pin.sha256 });
  try {
    const plan = { schema: 'algory-shadow-model-pricing-fixture-v1', provider: 'gemini', role, model, policy };
    const pricing = save('pricing.json', plan);
    const protocol = { candidateSha256: hash('synthetic candidate'), evaluatorPlanSha256: hash('synthetic evaluator'),
      frozenAt, minimumPairs: 1, minimumDisagreements: 1,
      modelCostPolicy: { role, usageBinding: 'pinned-pair-attempts-v1', quoteNumerator: '1', quoteDenominator: '1' } };
    const protocolSha256 = hash(protocol);
    const genuineFile = 'genuine.sqlite', genuinePath = join(root, genuineFile);
    const db = new Database(genuinePath, { create: true });
    let attemptId: string;
    try {
      const ledger = new AgentUsageLedger(db, JSON.stringify(policy));
      attemptId = db.transaction(() => {
        const reservation = ledger.reserve(createdAt.slice(0, 10), createdAt, model, role, 0);
        ledger.finish(reservation, 'response', { promptTokenCount: 10, cachedContentTokenCount: 0,
          candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 15 });
        return reservation.id;
      })();
    } finally { db.close(); }

    const id = 'synthetic-veto';
    const actions = { deterministic: 'allow', model: 'block', modelRecordedAt };
    const decisionLinks = save('decision-links.json', { schema: 'algory-shadow-decision-links-v1', protocolSha256,
      links: [{ pairId: id, decidedAt, ...actions, attemptIds: [attemptId] }] });
    const outcome = save('outcome.json', { pairId: id, closedAt, afterCostPnlMicros: '-40' });

    function pairSnapshot(name: string, file: string) {
      const path = join(root, file);
      const ledger = { file, sha256: sha256Hex(readFileSync(path)) };
      const receipt = readShadowModelCosts(path, ledger.sha256, role, frozenAt, decidedAt);
      const { sha256: usageReceiptSha256, ...costBody } = receipt;
      expect(hash(costBody)).toBe(usageReceiptSha256);
      expect(receipt.attempts.map(a => a.id)).toEqual([attemptId]);
      const costReceipt = save(name + '.cost.json', receipt);
      const bundle = save(name + '.bundle.json', { schema: 'algory-btc-shadow-veto-v2', protocol, pairs: [
        { id, decidedAt, closedAt, ...actions, counterfactualRecordedAt: closedAt, counterfactualSha256: outcome.sha256,
          afterCostPnlMicros: '-40', modelCostMicros: receipt.costMicros, usageReceiptSha256 },
      ] });
      return { name, bundle, ledger, costReceipt, usageReceiptSha256 };
    }
    function compare(record: ReturnType<typeof pairSnapshot>, frozenPricing?: FilePin) {
      return readBtcShadowVeto(locate(record.bundle).path, record.bundle.sha256, protocolSha256, closedAt,
        locate(record.ledger), locate(decisionLinks), frozenPricing && locate(frozenPricing));
    }
    function cli(record: ReturnType<typeof pairSnapshot>) {
      const { bundle, ledger } = record;
      const args = [bundle.file, bundle.sha256, protocolSha256, closedAt, '--ledger', ledger.file, ledger.sha256,
        '--decision-links', decisionLinks.file, decisionLinks.sha256, '--fixture-pricing', pricing.file, pricing.sha256];
      const result = Bun.spawnSync([process.execPath, resolve(import.meta.dir, '../scripts/btc-shadow-veto.ts'), ...args],
        { cwd: root, stdout: 'pipe', stderr: 'pipe' });
      return { args, exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
    }

    const genuine = pairSnapshot('genuine', genuineFile);
    const report = compare(genuine, pricing);
    const ordinary = compare(genuine);
    expect(ordinary).not.toHaveProperty('fixturePricingFileSha256');
    const { fixturePricingFileSha256, ...legacy } = report;
    expect(fixturePricingFileSha256).toBe(sha256Hex(readFileSync(locate(pricing).path)));
    expect(legacy).toEqual(ordinary);
    const { inputFileSha256, reportSha256, ...body } = legacy;
    expect(inputFileSha256).toBe(genuine.bundle.sha256);
    expect(hash(body)).toBe(reportSha256);

    const changedPlan = save('changed-pricing.json', { ...plan, model: otherModel });
    expect(changedPlan.sha256).not.toBe(pricing.sha256);
    const stalePin = { file: changedPlan.file, sha256: pricing.sha256 };
    const staleRefusal = 'Frozen shadow pricing differs from its independent pin';
    expect(() => compare(genuine, stalePin)).toThrow(staleRefusal);
    // Avoiding the declared 40-micro loss earns 40 before the 20-micro call.
    expect(report).toMatchObject({ status: 'descriptive-only', counts: { pairs: 1, avoidedLosers: 1 },
      economics: { modelCostMicros: '20', deterministicPnlMicros: '-40', modelPnlBeforeProviderCostMicros: '0',
        incrementalNetPnlMicros: '20' } });
    const genuineCli = cli(genuine);
    expect(genuineCli.exitCode).toBe(3);
    expect(JSON.parse(genuineCli.stdout)).toEqual(report);

    const altered = [
      { name: 'wrong-model', recordedModel: otherModel, refusal: 'Shadow model differs from frozen dispatch' },
      { name: 'wrong-rate', recordedModel: model, refusal: 'Shadow rate differs from frozen card' },
    ].map(({ name, recordedModel, refusal }) => {
      const file = name + '.sqlite', path = join(root, file);
      copyFileSync(genuinePath, path, constants.COPYFILE_EXCL);
      const copy = new Database(path);
      try {
        expect(copy.query('UPDATE agent_model_attempts SET model=?, rate=?, reserved_micros=?, estimated_micros=? WHERE id=?')
          .run(recordedModel, JSON.stringify(premium), premium.reserveMicros, 50, attemptId).changes).toBe(1);
      } finally { copy.close(); }
      const record = pairSnapshot(name, file);
      expect(record.ledger.sha256).not.toBe(genuine.ledger.sha256);
      expect(record.usageReceiptSha256).not.toBe(genuine.usageReceiptSha256);
      expect(record.bundle.sha256).not.toBe(genuine.bundle.sha256);
      const ordinaryReport = compare(record);
      expect(ordinaryReport).toMatchObject({ status: 'descriptive-only', economics: { modelCostMicros: '50', incrementalNetPnlMicros: '-10' } });
      expect(() => compare(record, pricing)).toThrow(refusal);
      const rejected = cli(record);
      expect(rejected.exitCode).toBe(64);
      expect(rejected.stdout).toBe('');
      expect(rejected.stderr.trim()).toBe(refusal);
      return { ...record, ordinaryReport, refusal, cli: rejected };
    });

    save('evidence.json', { schema: 'btc-shadow-paired-pricing-fixture-v1', fixtureOnly: true, protocolSha256, asOf: closedAt,
      attemptId, pricing, decisionLinks, outcome, stalePricing: { changedPlan, supplied: stalePin, refusal: staleRefusal }, genuine: { ...genuine, report, cli: genuineCli }, altered });
  } finally { if (!retained) rmSync(root, { recursive: true, force: true }); }
});
