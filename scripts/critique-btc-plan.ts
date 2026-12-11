/** A preregistration check over plan bytes only. This command never admits a trial. */
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { assertSafePath } from '../src/path-safety';
import { BTC_BINDING_SCHEMA, BTC_HOURLY_BREAKOUT, BTC_PREFLIGHT_INPUT_LIMITS, btcEvaluatorPlanDigest, btcHoldoutTradeCapacity, type BtcEvaluatorBinding } from '../src/btc-preflight-binding';
import { btcRestCandleTiming } from '../src/btc-paper-candle-clock';
import { HOLDOUT_LIMITS, parseUtcWindow, validateHoldoutProtocol } from '../src/research-holdouts';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';

const { barMs, id } = BTC_HOURLY_BREAKOUT;
const usage = 'Usage: bun scripts/critique-btc-plan.ts <prospective-protocol.json> [--rest-candle-binding <evaluator-binding.json>]';
const scope = { input: 'preregistration-only', marketDataRead: false, resultsRead: false, scoring: false, holdoutAdmission: false } as const;

export function critiqueBtcPlan(bytes: Uint8Array, restBindingBytes?: Uint8Array) {
  if (bytes.byteLength === 0 || bytes.byteLength > HOLDOUT_LIMITS.protocolBytes) throw new Error('Protocol bytes exceed the plan review bounds');
  const checked = validateHoldoutProtocol(strictJsonParse(bytes));
  const base = { schema: 'algory-btc-plan-critique-v1', inputSha256: sha256Hex(bytes), protocolSha256: checked.protocolSha256, scope } as const;
  const p = checked.protocol;
  if (!p) return { ...base, status: 'invalid-protocol', structuralErrors: checked.errors, capacity: null, findings: [] } as const;

  const window = parseUtcWindow(p.window)!;
  const tradeCapacity = btcHoldoutTradeCapacity((window.endMs - window.startMs) / barMs);
  const capacity = {
    ...tradeCapacity,
    requestedMinimumClosedRoundTrips: p.uncertainty.minimumTrades,
    theoreticalMinimumWindowHoursForRequestedFloor: tradeCapacity.warmupHours + 1 + 2 * p.uncertainty.minimumTrades,
  };
  const findings: { code: string; detail: string }[] = [];
  const add = (code: string, detail: string) => findings.push({ code, detail });
  if (p.candidates.length !== 1 || p.candidates[0].strategyId !== id || Object.keys(p.candidates[0].params).length !== 0) {
    add('single-fixed-rule-required', 'Review exactly the fixed hourly BTC breakout with an empty parameter map.');
  }
  if (!p.btcEvaluatorPlanSha256) add('evaluator-plan-unpinned', 'Pin the evaluator settings, including adverse latency, before freezing.');
  if (capacity.executableDecisionHours === 0) add('no-executable-decision', 'The first eligible close has no time for a subsequent receipt inside the proposed window.');
  if (capacity.theoreticalMaximumClosedRoundTrips < p.uncertainty.minimumTrades) {
    add('trade-floor-unreachable', 'Even perfect alternating signals and immediate full fills cannot reach the declared sample floor.');
  }
  if (p.uncertainty.meanBlockSeconds % (barMs / 1000) !== 0) {
    add('bootstrap-block-off-grid', 'The stationary block length must align with the hourly equity grid.');
  }
  if (p.rejection.maximumDrawdownUsd > p.config.capital) add('drawdown-exceeds-starting-capital', 'Review a drawdown cap above starting capital.');
  if (p.benchmarks.fundingInclusive.kind !== 'perp-hold-long' || p.benchmarks.fundingInclusive.notionalUsd !== p.config.notionalPerOrderUsd) {
    add('funded-benchmark-mismatch', 'The funded long benchmark uses the same order size and cost model as the candidate.');
  }
  for (const { gate } of checked.openGates) add('open-' + gate, 'Resolve this evidence gate before committing to the holdout.');
  let restCandleTiming: ReturnType<typeof btcRestCandleTiming> | undefined;
  if (restBindingBytes) {
    if (!restBindingBytes.byteLength || restBindingBytes.byteLength > BTC_PREFLIGHT_INPUT_LIMITS.binding) throw new Error('Invalid evaluator binding size');
    const binding = strictJsonParse(restBindingBytes) as BtcEvaluatorBinding;
    if (binding?.schema !== BTC_BINDING_SCHEMA || !p.btcEvaluatorPlanSha256 || binding.protocolSha256 !== checked.protocolSha256 ||
        btcEvaluatorPlanDigest(binding) !== p.btcEvaluatorPlanSha256 || binding.execution?.latencyMs !== p.costs.executionDelayMs ||
        p.costs.feeTier !== 'standard') throw new Error('REST clock review requires the pinned Standard evaluator binding for this protocol');
    restCandleTiming = btcRestCandleTiming(binding.execution.latencyMs, binding.execution.attemptWindowMs);
    if (!restCandleTiming.canFitExclusiveDeadline) add('rest-candles-miss-ioc-deadline', 'Even the earliest permitted REST candle receipt plus IOC latency reaches or exceeds the exclusive attempt deadline.');
    add('rest-candles-decide-after-close', 'The REST source observes finalized candles after the historical decision clock. Qualify a candle source and use the same observed decision timing in both protocols before scoring.');
  }
  return { ...base, status: findings.length ? 'changes-required' : 'screened', structuralErrors: [], capacity, findings,
    ...(restCandleTiming && { restCandleTiming }) } as const;
}

function readPlanFile(file: string, limit: number) {
  const path = assertSafePath(file);
  if (!lstatSync(path).isFile()) throw new Error('Expected a bounded plan file');
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error('Expected a bounded plan file');
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw new Error('Plan changed while reading');
    return buffer.subarray(0, length);
  } finally { closeSync(fd); }
}

if (import.meta.main) {
  const [path, flag, binding, ...other] = Bun.argv.slice(2);
  if (path === '--help' && !flag) console.log(usage);
  else {
    try {
      if (!path || path.startsWith('--') || other.length || (flag !== undefined && (flag !== '--rest-candle-binding' || !binding))) throw new Error(usage);
      const report = critiqueBtcPlan(readPlanFile(path, HOLDOUT_LIMITS.protocolBytes),
        binding ? readPlanFile(binding, BTC_PREFLIGHT_INPUT_LIMITS.binding) : undefined);
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.status === 'screened' ? 0 : report.status === 'changes-required' ? 1 : 2;
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 2;
    }
  }
}
