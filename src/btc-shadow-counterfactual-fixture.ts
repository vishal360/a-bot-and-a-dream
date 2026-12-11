/** Synthetic BTC counterfactual replay. No provider, orders or market inputs. */
import { canonicalBytes, isIso, sha256Hex, strictJsonParse } from './paper-release-manifest';
import { BTC_SHADOW_VETO_MAX_BYTES, BTC_SHADOW_VETO_SCHEMA_V2, compareBtcShadowVeto, type ShadowCostReadback } from './btc-shadow-veto';
import { replayBtcShadowVetoConsumptionFixture, type FixtureEvidence, type FixturePin } from './btc-shadow-veto-consumption-fixture';

export const NO_MODEL_RULE = Object.freeze({
  schema: 'btc-shadow-fixture-rule-v1', signal: 'allow-if-last-two-prices-rise',
  entry: 'first-price-strictly-after-decision', exit: 'price-at-frozen-close', rounding: 'exact-notional-ceil-cost-per-leg',
});
const hash = (value: unknown) => sha256Hex(canonicalBytes(value));
function fields(value: unknown, names: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}
function reopen(pin: FixturePin, maxBytes = 65536) {
  if (!(pin.bytes instanceof Uint8Array) || pin.bytes.length > maxBytes) throw new Error('Invalid fixture evidence size');
  const bytes = new Uint8Array(pin.bytes);
  if (sha256Hex(bytes) !== pin.sha256) throw new Error('Fixture evidence differs from its pin');
  return strictJsonParse(bytes);
}
function positiveUnits(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,17}$/.test(value)) throw new Error('Invalid fixture price or quantity');
  return BigInt(value);
}
function readPlan(pin: FixturePin) {
  const p = reopen(pin);
  if (!fields(p, ['schema', 'synthetic', 'frozenAt', 'quantityBtcE8', 'oneWayCostBps', 'closeAfterMs']) ||
      p.schema !== 'btc-shadow-fixture-plan-v1' || p.synthetic !== true || !isIso(p.frozenAt) ||
      typeof p.oneWayCostBps !== 'number' || !Number.isInteger(p.oneWayCostBps) || p.oneWayCostBps < 0 || p.oneWayCostBps > 10000 ||
      typeof p.closeAfterMs !== 'number' || !Number.isSafeInteger(p.closeAfterMs) || p.closeAfterMs < 1 || p.closeAfterMs > 86400000)
    throw new Error('Invalid frozen fixture plan');
  return { frozenAt: p.frozenAt, quantity: positiveUnits(p.quantityBtcE8), bps: BigInt(p.oneWayCostBps), holdMs: p.closeAfterMs };
}

type Decision = ReturnType<typeof replayBtcShadowVetoConsumptionFixture>;

/** Evaluator uses only the frozen no-model signal and price tape to decide and value the trade. */
function replayPrices(tapePin: FixturePin, plan: ReturnType<typeof readPlan>, decision: Decision, pairSha256: string) {
  const t = reopen(tapePin);
  if (!fields(t, ['schema', 'synthetic', 'pairId', 'decidedAt', 'closedAt', 'prices']) ||
      t.schema !== 'btc-shadow-fixture-tape-v1' || t.synthetic !== true || t.pairId !== decision.pairId ||
      t.decidedAt !== decision.decidedAt || !isIso(t.closedAt) ||
      Date.parse(t.closedAt) - Date.parse(t.decidedAt) !== plan.holdMs ||
      !Array.isArray(t.prices) || t.prices.length < 4 || t.prices.length > 512)
    throw new Error('Fixture tape differs from frozen decision window');
  let previousAt = '';
  const prices = t.prices.map((point: unknown) => {
    if (!fields(point, ['at', 'priceMicros']) || !isIso(point.at) || point.at <= previousAt)
      throw new Error('Invalid or unordered fixture observation');
    previousAt = point.at;
    return { at: point.at, price: positiveUnits(point.priceMicros) };
  });
  const entryIndex = prices.findIndex(point => point.at > decision.decidedAt);
  const exit = prices[prices.length - 1];
  if (entryIndex < 2 || entryIndex >= prices.length - 1 || exit.at !== t.closedAt ||
      prices[entryIndex - 1].at >= decision.reservedAt)
    throw new Error('Missing causal signal or distinct entry and close');
  const action = prices[entryIndex - 1].price > prices[entryIndex - 2].price ? 'allow' : 'block';
  // A v2 opportunity return can also price an unblocked alternative. This particular fixture
  // only claims the observed no-model long, where that return equals the no-model outcome.
  if (action !== 'allow' || action !== decision.deterministic) throw new Error('Fixture replay did not reproduce the frozen allow');
  const notional = (price: bigint) => {
    const product = price * plan.quantity;
    if (product % 100000000n !== 0n) throw new Error('Fixture notional is not exactly representable');
    return product / 100000000n;
  };
  const entry = prices[entryIndex], buy = notional(entry.price), sell = notional(exit.price);
  const cost = (value: bigint) => (value * plan.bps + 9999n) / 10000n;
  return { schema: 'btc-shadow-fixture-outcome-v1', protocolSha256: decision.protocolSha256,
    pairSha256, decisionSha256: decision.recordSha256, tapeSha256: tapePin.sha256, pairId: decision.pairId,
    decidedAt: decision.decidedAt, closedAt: t.closedAt, action, entryAt: entry.at,
    entryNotionalMicros: buy.toString(), exitNotionalMicros: sell.toString(), entryCostMicros: cost(buy).toString(),
    exitCostMicros: cost(sell).toString(), afterCostPnlMicros: (sell - buy - cost(buy) - cost(sell)).toString() };
}

type ComparisonInput = {
  protocol: { frozenAt: string; candidateSha256: string; evaluatorPlanSha256: string }; expectedProtocolSha256: string;
  policy: FixturePin; comparison: FixturePin; links: FixturePin; asOf: string; readCost: ShadowCostReadback;
};

type DecisionInput = { pair: FixtureEvidence; decision: FixturePin; tape: FixturePin; outcome: FixturePin };

type BatchInput = ComparisonInput & { decisions: readonly DecisionInput[] };

export function compareShadowCounterfactualBatchFixture(input: BatchInput & { frozenPaths: FixturePin }) {
  const frozen = reopen(input.frozenPaths);
  if (!fields(frozen, ['protocolSha256', 'tapeSha256']) || frozen.protocolSha256 !== input.expectedProtocolSha256 ||
      !Array.isArray(frozen.tapeSha256) || frozen.tapeSha256.length !== input.decisions.length ||
      !frozen.tapeSha256.every((digest, index) => digest === input.decisions[index].tape.sha256))
    throw new Error('Fixture tapes differ from the ordered frozen paths');
  return compareDecisionEvidence(input);
}

function compareDecisionEvidence(input: BatchInput) {
  const { decisions, expectedProtocolSha256 } = input;
  if (!Array.isArray(decisions) || !decisions.length) throw new Error('Counterfactual requires decision evidence');
  const plan = readPlan(input.policy);
  const bundle = reopen(input.comparison, decisions.length > 1 ? BTC_SHADOW_VETO_MAX_BYTES : undefined);
  const invalidProtocol = decisions.length === 1 ? 'Counterfactual requires one v2 pair under its pinned fixture protocol'
    : 'Counterfactual requires matching v2 pairs under the pinned fixture protocol';
  if (hash(input.protocol) !== expectedProtocolSha256 || input.protocol.candidateSha256 !== hash(NO_MODEL_RULE) ||
      input.protocol.evaluatorPlanSha256 !== input.policy.sha256 || input.protocol.frozenAt !== plan.frozenAt ||
      !fields(bundle, ['schema', 'protocol', 'pairs']) || bundle.schema !== BTC_SHADOW_VETO_SCHEMA_V2 ||
      !Array.isArray(bundle.pairs) || bundle.pairs.length !== decisions.length)
    throw new Error(invalidProtocol);

  const replays = decisions.map((item: DecisionInput) => {
    const decision = replayBtcShadowVetoConsumptionFixture(item.pair, item.decision);
    if (decision.protocolSha256 !== expectedProtocolSha256 || plan.frozenAt >= decision.reservedAt)
      throw new Error(invalidProtocol);
    const replay = replayPrices(item.tape, plan, decision, item.pair.pair.sha256);
    const expectedSha = hash(replay);
    const claimed = reopen(item.outcome);
    const outcomeMatches = item.outcome.sha256 === expectedSha && hash(claimed) === expectedSha;
    return { decision, outcomeMatches, outcome: {
      id: decision.pairId, decidedAt: decision.decidedAt, closedAt: replay.closedAt,
      deterministic: decision.deterministic, model: decision.model, modelRecordedAt: decision.modelRecordedAt,
      afterCostPnlMicros: replay.afterCostPnlMicros, counterfactualRecordedAt: replay.closedAt, counterfactualSha256: expectedSha,
    } };
  });

  // v2 reads each row's cost window, then its outcome, in comparison order.
  let index = 0;
  return compareBtcShadowVeto(bundle, expectedProtocolSha256, input.asOf, scope => {
    const { decision } = replays[index];
    if (scope.to !== decision.decidedAt) throw new Error('Fixture decision differs from cost window');
    const receipt = input.readCost(scope);
    const selected = receipt.attempts?.find(a => a.id === decision.reservationId);
    if (!selected || selected.createdAt !== decision.reservedAt || (decision.model !== 'unavailable' && selected.outcome !== 'response'))
      throw new Error('Selected fixture reservation differs from cost readback');
    return receipt;
  }, input.links, pairId => {
    const { outcome, outcomeMatches } = replays[index++];
    if (outcome.id !== pairId || !outcomeMatches) throw new Error('Shadow outcome differs from price replay');
    return outcome;
  });
}

export function compareShadowCounterfactualFixture(input: ComparisonInput & DecisionInput) {
  return compareDecisionEvidence({ ...input, decisions: [input] });
}
