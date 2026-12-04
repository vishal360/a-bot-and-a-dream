import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { BtcStatisticsPayload } from './btc-statistics-input';
import { strictJsonParse } from './paper-release-manifest';

export class BtcStatisticsResponseError extends Error {}

function requestBytes(payload: BtcStatisticsPayload) { return Buffer.from(JSON.stringify(payload), 'utf8'); }
export function btcStatisticsRequestSha256(payload: BtcStatisticsPayload) {
  return createHash('sha256').update(requestBytes(payload)).digest('hex');
}

export function verifyBtcStatisticsResponse(payload: BtcStatisticsPayload, response: unknown) {
  const record = response as Record<string, unknown> | null;
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.schema !== payload.schema || record.inputSha256 !== btcStatisticsRequestSha256(payload)) {
    throw new BtcStatisticsResponseError('Statistics worker result does not match its exact input');
  }
  return record;
}

/** Execute the local statistics worker and reject any response for different request bytes. */
export function runBtcStatisticsWorker(payload: BtcStatisticsPayload, { quantstats = false }: { quantstats?: boolean } = {}) {
  const python = process.env.ALGORY_RESEARCH_PYTHON ?? Bun.which('python');
  if (!python) throw new Error('Install the research dependencies and set ALGORY_RESEARCH_PYTHON to that interpreter');
  const input = requestBytes(payload);
  const worker = Bun.spawnSync([python, resolve(import.meta.dir, '../research/btc_trial_statistics.py'), ...(quantstats ? ['--quantstats'] : [])], {
    stdin: input, stdout: 'pipe', stderr: 'pipe', timeout: 30_000, maxBuffer: 256 * 1024,
  });
  if (!worker.success) throw new Error(`Statistics worker failed (${worker.exitCode}): ${worker.stderr.toString().trim().slice(0, 500)}`);
  let result: unknown;
  try { result = strictJsonParse(worker.stdout); }
  catch { throw new BtcStatisticsResponseError('Statistics worker returned invalid JSON'); }
  return verifyBtcStatisticsResponse(payload, result);
}
