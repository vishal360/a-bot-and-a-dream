/** A preregistration check over plan bytes only. This command never admits a trial. */
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { assertSafePath } from '../src/path-safety';
import { BTC_HOURLY_BREAKOUT, btcHoldoutTradeCapacity } from '../src/btc-preflight-binding';
import { HOLDOUT_LIMITS, parseUtcWindow, validateHoldoutProtocol } from '../src/research-holdouts';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';

const { barMs, id } = BTC_HOURLY_BREAKOUT;
const usage = 'Usage: bun scripts/critique-btc-plan.ts <prospective-protocol.json>';
const scope = { input: 'preregistration-only', marketDataRead: false, resultsRead: false, scoring: false, holdoutAdmission: false } as const;

export function critiqueBtcPlan(bytes: Uint8Array) {
  if (bytes.byteLength === 0 || bytes.byteLength > HOLDOUT_LIMITS.protocolBytes) throw new Error('Protocol bytes exceed the plan review bounds');
  const checked = validateHoldoutProtocol(strictJsonParse(bytes));
  const base = { schema: 'algory-btc-plan-critique-v1', inputSha256: sha256Hex(bytes), protocolSha256: checked.protocolSha256, scope } as const;
  const p = checked.protocol;
  if (!p) return { ...base, status: 'invalid-protocol', structuralErrors: checked.errors, capacity: null, findings: [] } as const;

  const window = parseUtcWindow(p.window)!;
  const capacity = { ...btcHoldoutTradeCapacity((window.endMs - window.startMs) / barMs), requestedMinimumClosedRoundTrips: p.uncertainty.minimumTrades };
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
  return { ...base, status: findings.length ? 'changes-required' : 'screened', structuralErrors: [], capacity, findings } as const;
}

if (import.meta.main) {
  const [path, ...other] = Bun.argv.slice(2);
  if (path === '--help' && other.length === 0) console.log(usage);
  else {
    try {
      if (!path || path.startsWith('--') || other.length) throw new Error(usage);
      const file = assertSafePath(path);
      if (!lstatSync(file).isFile()) throw new Error('Expected a bounded protocol file');
      const fd = openSync(file, 'r');
      let bytes: Uint8Array;
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > HOLDOUT_LIMITS.protocolBytes) throw new Error('Expected a bounded protocol file');
        const buffer = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < buffer.length) {
          const count = readSync(fd, buffer, length, buffer.length - length, null);
          if (!count) break;
          length += count;
        }
        if (length !== stat.size) throw new Error('Protocol changed while reading');
        bytes = buffer.subarray(0, length);
      } finally { closeSync(fd); }
      const report = critiqueBtcPlan(bytes);
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.status === 'screened' ? 0 : report.status === 'changes-required' ? 1 : 2;
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 2;
    }
  }
}
