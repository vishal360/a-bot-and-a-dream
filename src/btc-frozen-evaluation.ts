/** Evaluate the frozen BTC settings and shared statistics after admission by a trusted caller. */
import type { verifyBtcInputSnapshot } from './btc-input-snapshot';
import { hasVerifiedBtcVenueMarkLineage } from './btc-input-lineage';
import { btcStatisticsInput, type BtcStatisticsPayload } from './btc-statistics-input';
import { BtcStatisticsResponseError, btcStatisticsRequestSha256, runBtcStatisticsWorker, verifyBtcStatisticsResponse } from './btc-statistics-worker';
import { decideBtcTrial, decideBtcWorkerResult } from './btc-trial-decision';
import { combineBtcScenarioDecisions } from './btc-trial-scenarios';

type VerifiedSnapshot = ReturnType<typeof verifyBtcInputSnapshot>;

export function evaluateFrozenBtcTrial(snapshot: VerifiedSnapshot, worker: (payload: BtcStatisticsPayload) => unknown = runBtcStatisticsWorker) {
  // Inspect the private input snapshot and require the original lineage object for v6.
  if (snapshot.usesVenueMarks() && !hasVerifiedBtcVenueMarkLineage(snapshot)) {
    throw new Error('Frozen v6 statistics require verified venue mark archive lineage');
  }
  const { planSha256, scenarios, bootstrap, thresholds } = snapshot.evaluateCommittedScenarios();
  const decisions: Parameters<typeof combineBtcScenarioDecisions>[0] = {};
  const results = scenarios.map(({ id, report }) => {
    const bridge = btcStatisticsInput(report, bootstrap);
    const base = { id, report };
    if (bridge.status !== 'ready') {
      const decision = decideBtcTrial(thresholds, { status: 'missing-marks' });
      decisions[id] = decision;
      return { ...base, inputSha256: null, workerResult: null, missing: bridge.missing, decision };
    }
    const inputSha256 = btcStatisticsRequestSha256(bridge.payload);
    try {
      const workerResult = verifyBtcStatisticsResponse(bridge.payload, worker(structuredClone(bridge.payload)));
      const decision = decideBtcWorkerResult(thresholds, bridge.payload, workerResult);
      decisions[id] = decision;
      return { ...base, inputSha256, workerResult, decision };
    } catch (error) {
      const status = error instanceof BtcStatisticsResponseError ? 'invalid-data' : 'unavailable';
      const decision = decideBtcTrial(thresholds, { status });
      decisions[id] = decision;
      return { ...base, inputSha256, workerResult: null, decision };
    }
  });
  return { planSha256, inputManifestSha256: snapshot.manifestSha256, combined: combineBtcScenarioDecisions(decisions), scenarios: results };
}
