/** Compare an independent Paper ledger prefix with one causal v6 valuation checkpoint. */
import { BTC_VENUE_MARK_EVALUATOR_VERSION, evaluatorDigest, type evaluateBtcExecution } from './btc-execution-evaluator';
import type { Fill } from './ledger';
import { markedMicros, paperBalance, type FundingEvent } from './paper-ledger';
import { units } from './paper-math';

type Report = ReturnType<typeof evaluateBtcExecution>;

export function reconcileBtcPaperValuationAt(report: Report, lane: 'strategy' | 'fundedLong', boundary: number,
  ledger: { capital: number; fills: readonly Fill[]; funding: readonly FundingEvent[] }) {
  const { resultSha256, ...body } = report;
  if (report.version !== BTC_VENUE_MARK_EVALUATOR_VERSION || resultSha256 !== evaluatorDigest(body) ||
      units(ledger.capital, 6) !== units(report.config.capital, 6)) throw new Error('Paper valuation requires a valid v6 report with the same initial cash');
  const { fromMs, toMs } = report.window;
  const trace = lane === 'strategy' ? report.strategy : report.baselines.fundedLong;
  const point = trace.equityGrid.find(row => row.t === boundary);
  if (!point) throw new Error('Paper valuation boundary is outside the frozen grid');
  const active = (time: string) => {
    const t = Date.parse(time);
    if (!Number.isSafeInteger(t) || t < fromMs) throw new Error('Paper ledger prefix must begin flat at the report window');
    return boundary !== fromMs && t <= boundary && t < toMs;
  };
  if (ledger.fills.length > 10_000 || ledger.funding.length > 1000 ||
      ledger.fills.some(row => row.account !== 'paper-mainnet' || row.symbol !== 'BTC-USD' || !row.settlement ||
        (row.settlement.leverage ?? 1) !== 1 || row.settlement.liquidationFeeMicros !== undefined) ||
      ledger.funding.some(row => row.symbol !== 'BTC-USD' || row.marketId !== 1)) throw new Error('Paper valuation requires bounded exact BTC-only, 1x ledger records');
  const fills = ledger.fills.filter(row => active(row.time));
  const funding = ledger.funding.filter(row => active(row.time));
  const paper = paperBalance(fills, ledger.capital, { funding });
  const held = paper.inventory.get('BTC-USD')?.quantity ?? 0n;
  const mark = point.venueMark;
  const marked = held === 0n ? 0n : mark ? markedMicros(held, Number(mark.price)) : null;
  let replayFees = 0n, replayFunding = 0n;
  for (const event of trace.events) {
    if (boundary === fromMs || event.t > boundary || event.t >= toMs) continue;
    if (event.kind === 'attempt' && event.stage === 'settlement') replayFees += BigInt(event.feeMicros);
    if (event.kind === 'funding') replayFunding += BigInt(event.paymentMicros);
  }
  const paperValues = { cashMicros: paper.cash.toString(), positionAtoms8: held.toString(), feesMicros: paper.fees.toString(),
    fundingMicros: paper.funding.toString(), equityMicros: marked === null ? null : (paper.cash + marked).toString() };
  const replayValues = { cashMicros: point.cashMicros, positionAtoms8: (BigInt(point.positionAtoms) * 10n ** BigInt(8 - report.market.sizeDecimals)).toString(),
    feesMicros: replayFees.toString(), fundingMicros: replayFunding.toString(), equityMicros: point.equityMicros };
  const differences = (Object.keys(paperValues) as (keyof typeof paperValues)[]).filter(key => paperValues[key] !== replayValues[key]);
  const status = differences.length ? 'divergent' : paperValues.equityMicros === null ? 'unknown-mark' : 'matched';
  return { schema: 'algory-btc-paper-valuation-checkpoint-v1', boundary, reportSha256: resultSha256, lane,
    status, differences, paper: paperValues, replay: replayValues, orderAuthority: false } as const;
}
