#!/usr/bin/env bun
/** Build paired v2 ledger fixtures from the v1 uncertainty runner's actual plan and rows. */
import { Database } from 'bun:sqlite';
import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withShadowModelSnapshot } from '../scripts/btc-shadow-model-costs';
import { AgentUsageLedger, shadowModelCostReadback } from '../src/agent-usage';
import { BTC_SHADOW_VETO_SCHEMA_V2 } from '../src/btc-shadow-veto';
import { canonicalBytes, sha256Hex, strictJsonParse } from '../src/paper-release-manifest';

type Input = {
  plan: { schema: string; synthetic: boolean; frozenAt: string; minimumPairs: number; minimumDisagreements: number };
  pairs: { id: string; decidedAt: string; closedAt: string; modelRecordedAt: string;
    deterministic: 'allow'; model: 'allow' | 'block'; modelCostMicros: string }[];
};
type Pin = { file: string; sha256: string };

const role = 'shadow-uncertainty', model = 'fixture-standard';
const standard = { inputMicrosPerMillion: 1_000_000, cachedMicrosPerMillion: 0,
  outputMicrosPerMillion: 1_000_000, reserveMicros: 10 };
const premium = { inputMicrosPerMillion: 25_000_000, cachedMicrosPerMillion: 0,
  outputMicrosPerMillion: 25_000_000, reserveMicros: 100 };
const policy = { version: 'fixture-v1', dailyMicros: 1000, models: { [model]: standard, 'fixture-premium': premium } };
const hash = (value: unknown) => sha256Hex(canonicalBytes(value));

function generate(directory: string, inputFile: string) {
  const { plan, pairs } = strictJsonParse(readFileSync(inputFile)) as Input;
  if (plan.schema !== 'btc-shadow-uncertainty-fixture-v1' || plan.synthetic !== true || pairs.length < 3)
    throw new Error('Expected the synthetic item 66 plan and paired rows');
  const root = resolve(directory);
  mkdirSync(root);
  function save(file: string, value: unknown): Pin {
    const bytes = canonicalBytes(value);
    writeFileSync(join(root, file), bytes, { flag: 'wx' });
    return { file, sha256: sha256Hex(bytes) };
  }

  const pricing = save('pricing.json', { schema: 'algory-shadow-model-pricing-fixture-v1', provider: 'gemini', role, model, policy });
  const protocol = { candidateSha256: hash('synthetic-shadow-uncertainty'), evaluatorPlanSha256: hash(plan),
    frozenAt: plan.frozenAt, minimumPairs: plan.minimumPairs, minimumDisagreements: plan.minimumDisagreements,
    modelCostPolicy: { role, usageBinding: 'pinned-pair-attempts-v1', quoteNumerator: '1', quoteDenominator: '1' } };
  const protocolSha256 = hash(protocol);
  const genuinePath = join(root, 'genuine.sqlite');
  const db = new Database(genuinePath, { create: true });
  const attempts = new Map<string, number>();
  const targetIndex = Math.floor(3 * pairs.length / 4);
  const targetPairId = pairs[targetIndex].id;
  const reservations: ReturnType<AgentUsageLedger['reserve']>[] = [];
  const metadata = (pair: Input['pairs'][number]) => {
    const output = pair.model === 'block' ? 1 : 3;
    return { promptTokenCount: 1, candidatesTokenCount: output, totalTokenCount: 1 + output };
  };
  try {
    const ledger = new AgentUsageLedger(db, JSON.stringify(policy));
    db.transaction(() => {
      for (const pair of pairs) {
        const createdAt = new Date(Date.parse(pair.modelRecordedAt) - 60_000).toISOString();
        const day = createdAt.slice(0, 10), used = attempts.get(day) ?? 0;
        const reservation = ledger.reserve(day, createdAt, model, role, used);
        // Leave just the target open so both snapshots finalize the very same reservation.
        if (reservations.length !== targetIndex) ledger.finish(reservation, 'response', metadata(pair));
        attempts.set(day, used + 1);
        reservations.push(reservation);
      }
    })();
  } finally { db.close(); }

  const target = reservations[targetIndex];
  const missingUsagePath = join(root, 'missing-usage.sqlite');
  copyFileSync(genuinePath, missingUsagePath, constants.COPYFILE_EXCL);
  for (const path of [genuinePath, missingUsagePath]) {
    const branch = new Database(path);
    try {
      const ledger = new AgentUsageLedger(branch, JSON.stringify(policy));
      ledger.finish(target, 'response', path === genuinePath ? metadata(pairs[targetIndex]) : undefined);
    } finally { branch.close(); }
  }

  const links = save('decision-links.json', { schema: 'algory-shadow-decision-links-v1', protocolSha256,
    links: pairs.map(({ id, decidedAt, deterministic, model, modelRecordedAt }, i) => ({
      pairId: id, decidedAt, deterministic, model, modelRecordedAt, attemptIds: [reservations[i].id],
    })) });

  function snapshot(name: 'genuine' | 'wrong-rate' | 'missing-usage') {
    const file = name + '.sqlite', path = join(root, file);
    const ledger = { file, sha256: sha256Hex(readFileSync(path)) };
    const costReceipts: Pin[] = [];
    const rows = withShadowModelSnapshot(path, ledger.sha256, snapshotDb => {
      const frozen = name === 'wrong-rate' ? undefined : { bytes: readFileSync(join(root, pricing.file)), sha256: pricing.sha256 };
      const readCost = shadowModelCostReadback(snapshotDb, ledger.sha256, frozen);
      return pairs.map((pair, i) => {
        const from = i === 0 ? plan.frozenAt : pairs[i - 1].decidedAt;
        const receipt = readCost({ role, from, to: pair.decidedAt });
        if (receipt.attempts.length !== 1 || receipt.attempts[0].id !== reservations[i].id)
          throw new Error('Unexpected linked attempt for ' + pair.id);
        const expected = name === 'missing-usage' && i === targetIndex ? null : pair.modelCostMicros;
        if (frozen && receipt.costMicros !== expected)
          throw new Error('Unexpected synthetic ledger charge for ' + pair.id);
        costReceipts.push(save(name + '.cost-' + (i + 1) + '.json', receipt));
        return { ...pair, modelCostMicros: receipt.costMicros, usageReceiptSha256: receipt.sha256 };
      });
    });
    const bundle = save(name + '.bundle.json', { schema: BTC_SHADOW_VETO_SCHEMA_V2, protocol, pairs: rows });
    return { ledger, bundle, costReceipts };
  }

  const genuine = snapshot('genuine');
  const missingUsage = snapshot('missing-usage');
  const wrongPath = join(root, 'wrong-rate.sqlite');
  copyFileSync(genuinePath, wrongPath, constants.COPYFILE_EXCL);
  const copy = new Database(wrongPath);
  try {
    // All fixture tokens are uncached; premium charges the same rate for input and output.
    const perToken = premium.inputMicrosPerMillion / 1_000_000;
    const update = copy.query(`UPDATE agent_model_attempts SET rate=?, reserved_micros=?,
      estimated_micros=(json_extract(usage,'$.prompt') + json_extract(usage,'$.output')) * ? WHERE id=?`);
    if (update.run(JSON.stringify(premium), premium.reserveMicros, perToken, target.id).changes !== 1)
      throw new Error('Expected exactly one synthetic attempt to reprice');
  } finally { copy.close(); }

  const wrongRate = snapshot('wrong-rate');
  save('manifest.json', { schema: 'item66-synthetic-shadow-priced-series-v2', fixtureOnly: true, pricing, links,
    protocolSha256, asOf: pairs[pairs.length - 1].closedAt, targetPairId, targetAttemptId: target.id, genuine, wrongRate, missingUsage });
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.length !== 2) throw new Error('Usage: bun research/item66_shadow_priced_series.ts <new-directory> <input.json>');
  generate(args[0], args[1]);
}
