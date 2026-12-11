/** Descriptive paired PnL for a frozen, isolated BTC shadow experiment. */
import { canonicalBytes, isIso, sha256Hex } from './paper-release-manifest';

export const BTC_SHADOW_VETO_SCHEMA = 'algory-btc-shadow-veto-v1';
export const BTC_SHADOW_VETO_MAX_BYTES = 4 * 1024 * 1024;
const maxPairs = 10_000;
const sha = /^[a-f0-9]{64}$/;
const id = /^[a-z0-9][a-z0-9-]{0,63}$/;
const micros = /^(0|-?[1-9][0-9]{0,17})$/;
type Action = 'allow' | 'block';

type Pair = {
  id: string; decidedAt: string; closedAt: string;
  deterministic: Action; model: Action | 'unavailable'; modelRecordedAt: string | null;
  afterCostPnlMicros: string | null; modelCostMicros: string | null;
  counterfactualRecordedAt: string | null; counterfactualSha256: string | null; usageReceiptSha256: string | null;
};

type Protocol = {
  candidateSha256: string; evaluatorPlanSha256: string; frozenAt: string;
  minimumPairs: number; minimumDisagreements: number;
};

type ModelCostPolicy = { role: string; quoteNumerator: string; quoteDenominator: string };
export type ShadowCostReadback = (scope: { role: string; from: string; to: string }) => { costMicros: string | null; sha256: string };
const ratio = /^[1-9][0-9]{0,8}$/;

const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const hex = (value: unknown): value is string => typeof value === 'string' && sha.test(value);
const numberInRange = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= maxPairs;
const action = (value: unknown): value is Action => value === 'allow' || value === 'block';
const amount = (value: unknown): value is string => typeof value === 'string' && micros.test(value);

/** Each row is a flat-to-flat opportunity scored by the same evaluator under fixed sizing. */
export function compareBtcShadowVeto(input: unknown, expectedProtocolSha256: string, asOf: string, readCost?: ShadowCostReadback) {
  if (!exact(input, ['schema', 'protocol', 'pairs']) || input.schema !== BTC_SHADOW_VETO_SCHEMA || !Array.isArray(input.pairs) || input.pairs.length > maxPairs) {
    throw new Error('Invalid shadow comparison envelope');
  }
  const raw = input.protocol;
  const protocolKeys = ['candidateSha256', 'evaluatorPlanSha256', 'frozenAt', 'minimumPairs', 'minimumDisagreements'];
  const hasCostPolicy = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'modelCostPolicy');
  if (!exact(raw, hasCostPolicy ? [...protocolKeys, 'modelCostPolicy'] : protocolKeys) ||
      !hex(raw.candidateSha256) || !hex(raw.evaluatorPlanSha256) || !isIso(raw.frozenAt) ||
      !numberInRange(raw.minimumPairs) || !numberInRange(raw.minimumDisagreements)) throw new Error('Invalid frozen shadow protocol');
  const cost = raw.modelCostPolicy;
  if (hasCostPolicy && (!exact(cost, ['role', 'quoteNumerator', 'quoteDenominator']) || typeof cost.role !== 'string' || !id.test(cost.role) ||
      typeof cost.quoteNumerator !== 'string' || !ratio.test(cost.quoteNumerator) ||
      typeof cost.quoteDenominator !== 'string' || !ratio.test(cost.quoteDenominator))) throw new Error('Invalid frozen model cost policy');
  if (hasCostPolicy !== !!readCost) throw new Error('Frozen model cost policy and pinned ledger readback must be supplied together');
  const costPolicy = cost as ModelCostPolicy | undefined;
  const protocol = raw as Protocol;
  const protocolSha256 = sha256Hex(canonicalBytes(protocol));
  if (!hex(expectedProtocolSha256) || protocolSha256 !== expectedProtocolSha256) throw new Error('Shadow protocol differs from its independent pin');
  if (!isIso(asOf) || asOf <= protocol.frozenAt) throw new Error('Invalid shadow evidence cutoff');
  const ids = new Set<string>();
  const usage = new Set<string>();
  let priorEnd = protocol.frozenAt, chargeFrom = protocol.frozenAt;
  let unavailable = 0, missingOutcomes = 0, missingCosts = 0, disagreements = 0, foregoneWinners = 0, avoidedLosers = 0;
  let deterministicPnl = 0n, modelPnl = 0n, modelCost = 0n, foregoneProfit = 0n, avoidedLoss = 0n;
  for (const row of input.pairs) {
    if (!exact(row, ['id', 'decidedAt', 'closedAt', 'deterministic', 'model', 'modelRecordedAt', 'afterCostPnlMicros', 'modelCostMicros',
      'counterfactualRecordedAt', 'counterfactualSha256', 'usageReceiptSha256']) || typeof row.id !== 'string' || !id.test(row.id) || ids.has(row.id) ||
      !isIso(row.decidedAt) || !isIso(row.closedAt) || row.decidedAt <= protocol.frozenAt || row.decidedAt < priorEnd || row.closedAt <= row.decidedAt || row.closedAt > asOf ||
      !action(row.deterministic) || !(action(row.model) || row.model === 'unavailable') ||
      (row.model === 'unavailable' ? row.modelRecordedAt !== null : !isIso(row.modelRecordedAt) || row.modelRecordedAt > row.decidedAt || row.modelRecordedAt <= protocol.frozenAt) ||
      (row.afterCostPnlMicros === null ? row.counterfactualSha256 !== null || row.counterfactualRecordedAt !== null :
        !amount(row.afterCostPnlMicros) || !hex(row.counterfactualSha256) || !isIso(row.counterfactualRecordedAt) ||
        row.counterfactualRecordedAt < row.closedAt || row.counterfactualRecordedAt > asOf) ||
      (row.modelCostMicros === null ? row.usageReceiptSha256 !== null : !amount(row.modelCostMicros) || row.modelCostMicros.startsWith('-') ||
        !hex(row.usageReceiptSha256) || usage.has(row.usageReceiptSha256))) throw new Error('Invalid, overlapping or duplicated shadow pair');
    const pair = row as Pair;
    if (costPolicy && readCost) {
      const receipt = readCost({ role: costPolicy.role, from: chargeFrom, to: pair.decidedAt });
      const denominator = BigInt(costPolicy.quoteDenominator);
      const quote = receipt.costMicros === null ? null : ((BigInt(receipt.costMicros) * BigInt(costPolicy.quoteNumerator) + denominator - 1n) / denominator).toString();
      if (quote !== pair.modelCostMicros || (quote !== null && receipt.sha256 !== pair.usageReceiptSha256)) {
        throw new Error(`Shadow model cost differs from sealed ledger for ${pair.id}`);
      }
      chargeFrom = pair.decidedAt;
    }
    ids.add(pair.id);
    priorEnd = pair.closedAt;
    if (pair.usageReceiptSha256) usage.add(pair.usageReceiptSha256);
    if (pair.model === 'unavailable') unavailable++;
    const modelAction = pair.model === 'unavailable' ? pair.deterministic : pair.model;
    if (modelAction !== pair.deterministic) disagreements++;
    if (pair.modelCostMicros === null) missingCosts++;
    else modelCost += BigInt(pair.modelCostMicros);
    if (pair.afterCostPnlMicros === null) { missingOutcomes++; continue; }
    const pnl = BigInt(pair.afterCostPnlMicros);
    if (pair.deterministic === 'allow') deterministicPnl += pnl;
    if (modelAction === 'allow') modelPnl += pnl;
    if (pair.deterministic === 'allow' && modelAction === 'block') {
      if (pnl > 0n) { foregoneWinners++; foregoneProfit += pnl; }
      if (pnl < 0n) { avoidedLosers++; avoidedLoss -= pnl; }
    }
  }
  const complete = !missingOutcomes && !missingCosts;
  const reasons: string[] = [];
  if (input.pairs.length < protocol.minimumPairs) reasons.push('too-few-pairs');
  if (disagreements < protocol.minimumDisagreements) reasons.push('too-few-disagreements');
  if (missingOutcomes) reasons.push('missing-counterfactuals');
  if (missingCosts) reasons.push('missing-model-costs');
  const body = {
    schema: 'algory-btc-shadow-veto-report-v1', asOf, protocolSha256, normalizedInputSha256: sha256Hex(canonicalBytes(input)),
    modelCostEvidence: readCost ? 'sealed-ledger-readback' : 'declared',
    status: reasons.length ? 'unmeasurable' : 'descriptive-only', reasons,
    counts: { pairs: input.pairs.length, disagreements, unavailable, missingOutcomes, missingCosts,
      foregoneWinners: complete ? foregoneWinners : null, avoidedLosers: complete ? avoidedLosers : null },
    economics: complete ? { deterministicPnlMicros: deterministicPnl.toString(), modelPnlBeforeProviderCostMicros: modelPnl.toString(),
      modelCostMicros: modelCost.toString(), incrementalNetPnlMicros: (modelPnl - deterministicPnl - modelCost).toString(),
      foregoneProfitMicros: foregoneProfit.toString(), avoidedLossMicros: avoidedLoss.toString() } : null,
    authority: { paperActivation: false, liveExecution: false, promotion: false },
  } as const;
  return { ...body, reportSha256: sha256Hex(canonicalBytes(body)) };
}
