import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BTC_SHADOW_VETO_SCHEMA, compareBtcShadowVeto } from '../src/btc-shadow-veto';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';

const now = '2026-01-02T00:00:00.000Z';
const protocol = { candidateSha256: '1'.repeat(64), evaluatorPlanSha256: '2'.repeat(64), frozenAt: '2026-01-01T00:00:00.000Z',
  minimumPairs: 5, minimumDisagreements: 3 };
const pin = sha256Hex(canonicalBytes(protocol));
const stamp = (minute: number) => new Date(Date.parse(protocol.frozenAt) + minute * 60_000).toISOString();
const pair = (number: number, deterministic: 'allow' | 'block', model: 'allow' | 'block' | 'unavailable', pnl: string, cost: string) => ({
  id: `pair-${number}`, decidedAt: stamp(2 * number), closedAt: stamp(2 * number + 1), deterministic, model,
  modelRecordedAt: model === 'unavailable' ? null : stamp(2 * number - 1), afterCostPnlMicros: pnl, modelCostMicros: cost,
  counterfactualRecordedAt: stamp(2 * number + 1), counterfactualSha256: sha256Hex(`counterfactual-${number}`),
  usageReceiptSha256: sha256Hex(`usage-${number}`),
});
const fixture = () => ({ schema: BTC_SHADOW_VETO_SCHEMA, protocol: { ...protocol }, pairs: [
  pair(1, 'allow', 'block', '100', '11'), pair(2, 'allow', 'block', '-250', '12'), pair(3, 'block', 'allow', '70', '13'),
  pair(4, 'allow', 'unavailable', '10', '4'), pair(5, 'allow', 'allow', '30', '1'),
] });

test('reports foregone winners, avoided losers, and every provider cost including fallback', () => {
  const { reportSha256, ...report } = compareBtcShadowVeto(fixture(), pin, now);
  expect(report.status).toBe('descriptive-only');
  expect(report.economics).toEqual({ deterministicPnlMicros: '-110', modelPnlBeforeProviderCostMicros: '110', modelCostMicros: '41',
    incrementalNetPnlMicros: '179', foregoneProfitMicros: '100', avoidedLossMicros: '250' });
  expect(report.counts).toMatchObject({ pairs: 5, disagreements: 3, unavailable: 1, foregoneWinners: 1, avoidedLosers: 1 });
  expect(report.authority).toEqual({ paperActivation: false, liveExecution: false, promotion: false });
  expect(reportSha256).toBe(sha256Hex(canonicalBytes(report)));
  expect(reportSha256).toBe('46ac9cfa81dcd751f2b169266cfd0543d4dcc39987d14c4e1badb82966b0d092');
});

test('v1 retains its digest with a legacy aggregate-only readback', () => {
  const input = fixture();
  const frozen = { ...input.protocol, modelCostPolicy: { role: 'fixture', quoteNumerator: '1', quoteDenominator: '1' } };
  const report = compareBtcShadowVeto({ ...input, protocol: frozen }, sha256Hex(canonicalBytes(frozen)), now, ({ to }) => {
    const pair = input.pairs.find(pair => pair.decidedAt === to)!;
    return { costMicros: pair.modelCostMicros, sha256: pair.usageReceiptSha256 };
  });
  expect(report.reportSha256).toBe('5ed67e5d9d50790cc2c4c5667fc953a6af3f3dd6b894ac569e1392b1f45e0d4f');
});

test('v2 checks readback attempt times against the requested pair window', () => {
  const input = fixture();
  const frozen = { ...protocol, modelCostPolicy: { role: 'fixture', quoteNumerator: '1', quoteDenominator: '1',
    usageBinding: 'pinned-pair-attempts-v1' } };
  const protocolSha256 = sha256Hex(canonicalBytes(frozen));
  const pairs = input.pairs.slice(0, 2);
  // Record the second answer at decision time so only the charge window excludes that endpoint.
  pairs[1].modelRecordedAt = pairs[1].decidedAt;
  const links = pairs.map((pair, index) => ({ pairId: pair.id, decidedAt: pair.decidedAt,
    deterministic: pair.deterministic, model: pair.model, modelRecordedAt: pair.modelRecordedAt,
    attemptIds: [`00000000-0000-0000-0000-00000000000${index}`] }));
  const bytes = canonicalBytes({ schema: 'algory-shadow-decision-links-v1', protocolSha256, links });

  function replay(secondStart: string) {
    return compareBtcShadowVeto({ schema: 'algory-btc-shadow-veto-v2', protocol: frozen, pairs }, protocolSha256, now,
      ({ from, to }) => {
        const index = pairs.findIndex(pair => pair.decidedAt === to);
        return { costMicros: pairs[index].modelCostMicros, sha256: pairs[index].usageReceiptSha256,
          attempts: [{ id: links[index].attemptIds[0], outcome: 'response', createdAt: index === 0 ? from : secondStart }] };
      }, { bytes, sha256: sha256Hex(bytes) });
  }

  expect(replay(pairs[0].decidedAt).graphCausalityVerified).toBe(false);
  for (const invalid of [stamp(1), pairs[1].decidedAt, '']) {
    expect(() => replay(invalid)).toThrow('linked attempt');
  }
});

test('missing cashflows or spend remain unknown even when sample floors pass', () => {
  const input = fixture();
  Object.assign(input.pairs[0], { afterCostPnlMicros: null, counterfactualRecordedAt: null, counterfactualSha256: null });
  Object.assign(input.pairs[2], { modelCostMicros: null, usageReceiptSha256: null });
  const report = compareBtcShadowVeto(input, pin, now);
  expect(report).toMatchObject({ status: 'unmeasurable', reasons: ['missing-counterfactuals', 'missing-model-costs'], economics: null });
  expect(report.counts.foregoneWinners).toBeNull();
  input.pairs.length = 1;
  expect(compareBtcShadowVeto(input, pin, now).reasons).toContain('too-few-disagreements');
});

test('refuses overlapping exposure, future evidence, late answers, and duplicate usage', () => {
  const cases = [
    { decidedAt: stamp(2) }, { closedAt: '2026-01-03T00:00:00.000Z' }, { modelRecordedAt: stamp(5) },
    { counterfactualRecordedAt: stamp(4) }, { usageReceiptSha256: fixture().pairs[0].usageReceiptSha256 },
    { modelCostMicros: '-1' }, { afterCostPnlMicros: '01' }, { id: 'pair-1' },
  ];
  for (const defect of cases) {
    const input = fixture();
    Object.assign(input.pairs[1], defect);
    expect(() => compareBtcShadowVeto(input, pin, now)).toThrow('shadow pair');
  }
  expect(() => compareBtcShadowVeto(fixture(), '3'.repeat(64), now)).toThrow('independent pin');
});

test('CLI requires exact bundle bytes and distinguishes descriptive results from invalid input', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-shadow-test-'));
  try {
    const path = join(root, 'paired.json');
    const bytes = JSON.stringify(fixture(), null, 2);
    const sha = sha256Hex(new TextEncoder().encode(bytes));
    writeFileSync(path, bytes);
    const args = [process.execPath, resolve('scripts/btc-shadow-veto.ts'), path, sha, pin, now];
    const result = Bun.spawnSync(args);
    expect(result.exitCode).toBe(3);
    expect(JSON.parse(result.stdout.toString()).inputFileSha256).toBe(sha);
    writeFileSync(path, bytes + '\n');
    expect(Bun.spawnSync(args).exitCode).toBe(64);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
