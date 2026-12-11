import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ResearchTrials, engineIdentity, sha256Hex } from '../../src/research-trials';
import { publishWorkbenchBtcDevelopment } from '../../src/workbench-btc-evidence';
import { buildBtcDevelopmentRolePacket, recordBtcDevelopmentReview, type BtcDevelopmentRole } from '../../src/workbench-btc-review';
import { dispatchBtcDevelopmentRole, sealBtcDevelopmentProviderReview } from '../../scripts/workbench-btc-role-dispatch';

const ENTRY = 'scripts/btc-stage-a.ts';
const RULES = ['btc-hourly-trend-breadth-v1', 'btc-hourly-failed-auction-v1'];
const market = 'lighter-btc-1';
const window = { fromMs: Date.UTC(2026, 7, 30), toMs: Date.UTC(2026, 10, 28) };

export function seedWorkbenchBtcEvidence(base: string, phase: 'development' | 'confirmation' = 'development',
  firstCandidate: 'parked' | 'cleared' | 'simulation-failed' = 'parked', policyExtra: Record<string, number> = {}) {
  const catalog = join(base, 'data', 'btc-workbench-evidence'), registryPath = join(base, 'data', 'research-trials.sqlite');
  const directory = join(base, phase + '-campaign'), resultName = `${phase}-report.json`;
  const engine = engineIdentity(process.cwd(), [ENTRY, 'research/btc_trial_statistics.py']);
  const tape = 'a'.repeat(64), source = 'b'.repeat(64);
  const development = { sha256: tape, sourceEvidenceSha256: source, window };
  const policy = { capitalMicros: 10_000_000_000, minimumExcessBps: 25, maximumDrawdownBps: 1200, seed: 20261205, ...policyExtra };
  const plan = Buffer.from(JSON.stringify({ schema: 'algory-btc-stage-a-plan-v1', market, family: RULES, policy, development, engine,
    confirmation: { mode: 'prospective-custody', window: { fromMs: Date.UTC(2026, 11, 6), toMs: Date.UTC(2027, 2, 6) } } }));
  const planSha256 = sha256Hex(plan);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'plan.json'), plan);
  const db = new ResearchTrials(registryPath);
  try {
    const trial = db.admitBtcStageA({ entry: ENTRY, lane: 'history-walkforward', engine,
      inputs: [{ role: 'stage-a-plan', ref: 'plan.json', sha256: planSha256 }, { role: 'stage-a-source', ref: `${phase}-source.json`, sha256: source },
        { role: 'stage-a-tape', ref: `${phase}-tape.json`, sha256: tape }],
      candidates: RULES.map(strategyId => ({ strategyId, params: {}, artifactHash: tape })), config: { phase }, inputDigest: source,
      membership: { mode: 'enumerated' } }, { ...window, market, phase });
    const passed = firstCandidate === 'cleared';
    const scenarios = (rule: number) => [2, 5, 10].map(cost => {
      if (rule === 0 && firstCandidate === 'simulation-failed') return { cost, closedCycles: 0, passed: false,
        excessCashMicros: null, excessMatchedMicros: null, drawdownMicros: '0', failure: 'size-rounded-to-zero', intervals: [] };
      const clears = rule === 0 && passed;
      return { cost, closedCycles: rule ? 75 : 61,
        excessCashMicros: rule ? '-1379039695' : clears ? '30000000' : '-69976030', excessMatchedMicros: rule ? '-1059376372' : '149911117',
        drawdownMicros: rule ? '1735400019' : '750050258', passed: clears, failure: null,
        intervals: cost === 5 ? [7, 14].map(() => ({ verdict: { reason: rule ? 'drawdown-limit' : clears ? 'both-floors-cleared' : 'interval-overlaps-floor' } })) : [] };
    });
    const report = Buffer.from(JSON.stringify({ schema: 'algory-btc-stage-a-audit-v1', phase, trialId: trial.id, planSha256,
      evaluationHash: trial.evaluationHash, tapeSha256: tape, developmentReportSha256: null, custodyReceiptSha256: null,
      authority: { historicalEvidenceOnly: true, ordersAuthorized: false, paperAuthorized: false, promotionAuthorized: false },
      evaluation: { survivor: passed ? { rule: RULES[0] } : null,
        trials: RULES.map((rule, index) => ({ rule, passed: index === 0 && passed, scenarios: scenarios(index) })) } }));
    const reportSha256 = sha256Hex(report);
    writeFileSync(join(directory, resultName), report);
    db.finish(trial.id, { status: 'completed', outcome: passed ? 'historical-criteria-cleared' : 'parked', resultRef: resultName, resultSha256: reportSha256 });
    return { registryPath, directory, catalog, trialId: trial.id, reportSha256 };
  } finally { db.close(); }
}

async function seedProviderReview(fixture: ReturnType<typeof seedWorkbenchBtcEvidence>, base: string) {
  const { catalog, trialId, reportSha256 } = fixture;
  const registry = new ResearchTrials(fixture.registryPath, { readonly: true });
  try {
    const asOf = registry.get(trialId).terminal!.recordedAt;
    const source = { evidenceRoot: catalog, registry, trialId, reportSha256, asOf };
    const deterministic = recordBtcDevelopmentReview(catalog, registry, source);
    const { roles } = JSON.parse(readFileSync(join(catalog, trialId, 'role-review-v1-deterministic', 'receipt.json'), 'utf8'));
    const model = 'gemini-local-dashboard-fixture', responseModelVersion = model + '-001';
    const protect = (value: unknown) => {
      const bytes = Buffer.from(JSON.stringify(value));
      return { bytes, sha256: sha256Hex(bytes) };
    };
    async function attempt(role: BtcDevelopmentRole) {
      const { packetSha256 } = buildBtcDevelopmentRolePacket(catalog, registry, source, role);
      const costPlan = protect({ schema: 'algory-btc-development-role-cost-plan-v1', role, packetSha256, model, from: asOf,
        to: new Date(Date.parse(asOf) + 60_000).toISOString(), maximumCostMicros: '20000', maximumPromptTokens: 1000 });
      const rateCard = protect({ schema: 'algory-btc-development-role-gemini-rate-v1', model, costPlanSha256: costPlan.sha256,
        responseModelVersion, inputMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000, cachedMicrosPerMillion: 100_000 });
      const inputs = { root: join(base, 'data', 'btc-workbench-role-dispatch'), costPlan, rateCard };
      const result = await dispatchBtcDevelopmentRole(source, role, { ...inputs, authorized: true, apiKey: 'fixture_provider_key_12345' }, async url =>
        url.endsWith(':countTokens') ? Response.json({ totalTokens: 700 }) : Response.json({ modelVersion: responseModelVersion, responseId: role,
          candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify(roles[role]) }] } }],
          usageMetadata: { promptTokenCount: 700, candidatesTokenCount: 130, thoughtsTokenCount: 20, totalTokenCount: 850 } }), () => asOf);
      return { ...inputs, receiptSha256: result.receiptFileSha256, directory: result.directory };
    }
    const researcher = await attempt('researcher'), reviewer = await attempt('reviewer');
    const provider = sealBtcDevelopmentProviderReview(source, researcher, reviewer);
    return { deterministic, provider, roleLedger: join(reviewer.directory, 'usage.sqlite') };
  } finally { registry.close(); }
}

if (import.meta.main) {
  const base = Bun.argv[2], fixture = seedWorkbenchBtcEvidence(base);
  publishWorkbenchBtcDevelopment(fixture.registryPath, fixture.catalog, fixture.directory, fixture.trialId);
  const reviews = Bun.argv[3] === '--provider' ? await seedProviderReview(fixture, base) : undefined;
  console.log(JSON.stringify({ ...fixture, reviews }));
}
