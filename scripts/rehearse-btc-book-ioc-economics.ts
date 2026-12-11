/** Synthetic-only settlement, funding and real Python statistics rehearsal. */
import { prepareBookIocEconomics } from '../src/btc-book-ioc-economics';
import { runBtcStatisticsWorker } from '../src/btc-statistics-worker';
import { decideBtcWorkerResult } from '../src/btc-trial-decision';
import { bookIocEconomicsFixture } from '../tests/fixtures/btc-book-ioc-economics';

try {
  if (Bun.argv.length > 2) throw new Error('This rehearsal accepts no market-data inputs');
  const result = prepareBookIocEconomics(bookIocEconomicsFixture());
  if (result.status !== 'ready') throw new Error('The synthetic book IOC accounts did not reconcile');
  const worker = runBtcStatisticsWorker(result.payload);
  const decision = decideBtcWorkerResult({
    minimumExcessMicros: { flat: 0, fundedHold: 0 }, maximumDrawdownMicros: 25_000_000,
    minimumPeriods: result.payload.bootstrap.minimumPeriods, minimumTrades: result.payload.bootstrap.minimumTrades,
  }, result.payload, worker);
  if (worker.status !== 'estimated' || decision.verdict === 'void') throw new Error('The production statistics worker did not reconcile the fixture');
  console.log(JSON.stringify({ schema: 'algory-btc-book-ioc-economics-rehearsal-v1', synthetic: true,
    benchmarks: result.benchmarks, candidate: result.candidate, control: result.control, periods: worker.periods,
    statisticsInputSha256: worker.inputSha256, statisticsStatus: worker.status, decision, authority: result.authority }, null, 2));
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
