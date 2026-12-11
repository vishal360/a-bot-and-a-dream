import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readShadowModelCosts } from '../scripts/btc-shadow-model-costs';
import { AgentUsageLedger, type ShadowPricingPin } from '../src/agent-usage';
import { digestFile } from '../src/backup-verification';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';

const role = 'shadow-pricing', controlRole = 'shadow-pricing-control';
const model = 'fixture-standard', otherModel = 'fixture-premium';
const day = '2026-01-01', from = day + 'T00:00:00.000Z', to = day + 'T01:00:00.000Z';
const createdAt = day + 'T00:30:00.000Z';
const standard = { inputMicrosPerMillion: 1_000_000, cachedMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000, reserveMicros: 100 };
const premium = { inputMicrosPerMillion: 3_000_000, cachedMicrosPerMillion: 750_000, outputMicrosPerMillion: 4_000_000, reserveMicros: 200 };
const policy = { version: 'fixture-v1', dailyMicros: 1000, models: { [model]: standard, [otherModel]: premium } };
const metadata = { promptTokenCount: 10, totalTokenCount: 15, candidatesTokenCount: 3, thoughtsTokenCount: 2, cachedContentTokenCount: 0 };

function save(root: string, file: string, value: unknown) {
  const bytes = canonicalBytes(value);
  writeFileSync(join(root, file), bytes, { flag: 'wx' });
  return { file, sha256: sha256Hex(bytes) };
}

function refusal(run: () => unknown, expected: string) {
  try { run(); } catch (error) {
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toBe(expected);
    return message;
  }
  throw new Error('Expected pricing readback to refuse: ' + expected);
}

test('independent dispatch pricing detects coherent rate and model substitutions in repinned snapshots', () => {
  const output = process.env.ALGORY_SHADOW_PRICING_DIR;
  const root = output ? resolve(output) : mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-shadow-pricing-'));
  if (output) mkdirSync(root);
  try {
    const freeze = { schema: 'algory-shadow-model-pricing-fixture-v1', provider: 'gemini', role, model, policy };
    const pricing = save(root, 'pricing.json', freeze);
    const pin = { bytes: readFileSync(join(root, pricing.file)), sha256: pricing.sha256 };
    const originalFile = 'original.sqlite';
    const originalPath = join(root, originalFile);
    const db = new Database(originalPath, { create: true });
    let targetId: string, controlId: string;
    try {
      const ledger = new AgentUsageLedger(db, JSON.stringify(policy));
      const dispatch = db.transaction((name: string, attemptRole: string, used: number) => {
        const attempt = ledger.reserve(day, createdAt, name, attemptRole, used);
        ledger.finish(attempt, 'response', metadata);
        return attempt.id;
      });
      targetId = dispatch(model, role, 0);
      controlId = dispatch(otherModel, controlRole, 1);
    } finally { db.close(); }

    function ordinary(name: string, databaseFile: string, attemptRole: string) {
      const path = join(root, databaseFile);
      const database = { file: databaseFile, sha256: digestFile(path).sha256 };
      const costWindow = readShadowModelCosts(path, database.sha256, attemptRole, from, to);
      const receipt = save(root, name + '.receipt.json', costWindow);
      const { sha256: receiptSha256, ...body } = costWindow;
      expect(sha256Hex(canonicalBytes(body))).toBe(receiptSha256);
      const inputs = { role: attemptRole, from, to };
      return { name, database, inputs, receipt, receiptSha256, costWindow };
    }
    function pinned(record: ReturnType<typeof ordinary>, pricingPin: ShadowPricingPin) {
      const { database, inputs } = record;
      return readShadowModelCosts(join(root, database.file), database.sha256, inputs.role, inputs.from, inputs.to, pricingPin);
    }

    const original = ordinary('original', originalFile, role);
    const control = ordinary('second-model-control', originalFile, controlRole);
    const usage = { prompt: 10, cached: 0, output: 3, thoughts: 2 };
    expect(original.costWindow).toMatchObject({ costMicros: '20', unpriced: 0, billedCostVerified: false,
      attempts: [{ id: targetId, model, rate: standard, usage, estimatedMicros: 20, outcome: 'response' }] });
    expect(control.costWindow).toMatchObject({ costMicros: '50', unpriced: 0,
      attempts: [{ id: controlId, model: otherModel, rate: premium, usage, estimatedMicros: 50 }] });
    expect(original.costWindow.attempts).toHaveLength(1);
    expect(control.costWindow.attempts).toHaveLength(1);
    expect(pinned(original, pin)).toEqual(original.costWindow);

    const wrongRate = 'Shadow rate differs from frozen card', wrongModel = 'Shadow model differs from frozen dispatch';
    // No cached tokens were reported, so changing only that tariff preserves the estimate.
    const sameCost = { ...standard, cachedMicrosPerMillion: premium.cachedMicrosPerMillion };
    const substitutions = [
      { name: 'wrong-rate', recordedModel: model, rate: premium, estimate: 50, reason: wrongRate },
      { name: 'wrong-model', recordedModel: otherModel, rate: premium, estimate: 50, reason: wrongModel },
      { name: 'same-cost', recordedModel: model, rate: sameCost, estimate: 20, reason: wrongRate },
    ];
    const altered = substitutions.map(({ name, recordedModel, rate, estimate, reason }) => {
      const file = name + '.sqlite', path = join(root, file);
      copyFileSync(originalPath, path, constants.COPYFILE_EXCL);
      const copy = new Database(path);
      try {
        const update = copy.query('UPDATE agent_model_attempts SET model=?, rate=?, reserved_micros=?, estimated_micros=? WHERE id=?');
        expect(update.run(recordedModel, JSON.stringify(rate), rate.reserveMicros, estimate, targetId).changes).toBe(1);
      } finally { copy.close(); }

      const record = ordinary(name, file, role);
      expect(record.costWindow).toEqual({ ...original.costWindow,
        scope: { ...original.costWindow.scope, snapshotSha256: record.database.sha256 },
        attempts: [{ ...original.costWindow.attempts[0], model: recordedModel, rate, estimatedMicros: estimate }],
        costMicros: String(estimate), sha256: record.receiptSha256 });
      return { ...record, pricingFile: pricing.file, pricingSha256: pin.sha256,
        refusal: refusal(() => pinned(record, pin), reason) };
    });
    const snapshots = [original, ...altered];
    expect(new Set(snapshots.map(record => record.database.sha256)).size).toBe(snapshots.length);
    expect(new Set(snapshots.map(record => record.receiptSha256)).size).toBe(snapshots.length);

    const swapped = altered.find(record => record.name === 'wrong-model')!;
    const changedPricing = save(root, 'altered-pricing.json', { ...freeze, model: otherModel });
    const changedBytes = readFileSync(join(root, changedPricing.file));
    expect(changedPricing.sha256).not.toBe(pin.sha256);
    expect(pinned(swapped, { bytes: changedBytes, sha256: changedPricing.sha256 })).toEqual(swapped.costWindow);
    const changedFreeze = { receiptName: swapped.name, pricingFile: changedPricing.file,
      actualSha256: changedPricing.sha256, suppliedSha256: pin.sha256,
      refusal: refusal(() => pinned(swapped, { bytes: changedBytes, sha256: pin.sha256 }),
        'Frozen shadow pricing differs from its independent pin') };

    save(root, 'evidence.json', { schema: 'btc-shadow-wrong-model-pricing-v1', fixtureOnly: true,
      pricing, dispatch: { role, model, createdAt, targetId, controlRole, controlModel: otherModel, controlId, metadata },
      original, control, altered, changedFreeze });
  } finally { if (!output) rmSync(root, { recursive: true, force: true }); }
});
