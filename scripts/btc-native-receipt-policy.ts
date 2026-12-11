/** Offline replay of one pinned recorder stream and a separately pinned decision-check log. */
import { evaluatorDigest } from '../src/btc-execution-evaluator';
import { replayNativeReceiptSlot, type NativeReceiptEvent, type NativeReceiptSlot } from '../src/btc-native-receipt-policy';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { inspectLighterBtcCandleHour } from './inspect-lighter-btc-candle-hour';
import { readBoundedCandleFile } from './verify-btc-candle-bundle';

const schema = 'btc-native-receipt-replay/v1';
const usage = 'Usage: bun scripts/btc-native-receipt-policy.ts <capture.ndjson> <trusted-capture-sha256> <plan.json> <trusted-plan-sha256> <as-of-ms>';
const validTime = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8.64e15;

// observationsSeen is the measured capture cursor at the check. Wall milliseconds
// alone cannot order a check against a frame delivered in that same millisecond.
type Plan = NativeReceiptSlot & { schema: typeof schema; captureSha256: string;
  decisionChecks: { atMs: number; observationsSeen: number }[] };

function replayCapture(capturePath: string, captureSha256: string, planPath: string, planSha256: string, asOfMs: number) {
  const planBytes = readBoundedCandleFile(planPath, 1024 * 1024);
  if (sha256Hex(planBytes) !== planSha256) throw new Error('Native receipt replay plan anchor mismatch');
  const plan = strictJsonParse(planBytes) as Plan;
  if (plan?.schema !== schema || Object.keys(plan).length !== 8 || plan.captureSha256 !== captureSha256 ||
      !Array.isArray(plan.decisionChecks)) throw new Error('Invalid replay plan or capture binding');
  const bytes = readBoundedCandleFile(capturePath, 16 * 1024 * 1024);
  const hour = inspectLighterBtcCandleHour(bytes, captureSha256);
  if (hour.endMs !== plan.nominalCloseMs) throw new Error('Replay plan is for another hour');
  const base = { schema, captureSha256, planSha256, asOfMs, captureStatus: hour.status, clockEvidence: hour.clockEvidence.status,
    scope: { orderAuthority: false, scoringAuthorized: false, forwardParityProven: false } };
  if (hour.status !== 'hourly-match' || hour.clockEvidence.status !== 'receipt-clocks-verified') {
    return { ...base, status: 'non-qualifying', clock: null };
  }

  // Recover the delivery position of the inspector's first accepted frame for
  // each close. A duplicate cannot move confirmation; all thirteen must be seen.
  const native = hour.native;
  if (!native) throw new Error('Verified capture lacks the native hourly close');
  const remaining = new Set([...hour.rollovers, native].map(row => row.frameSha256));
  const times: number[] = [];
  let confirmedAfter = 0;
  for (const line of bytes.toString('utf8').trimEnd().split('\n').slice(1, -1)) {
    const { receivedMs, frame } = JSON.parse(line); // already strictly decoded by the inspector
    times.push(receivedMs);
    if (remaining.size && frame.type === 'update/candle' && frame.candles.length === 2 &&
        remaining.delete(evaluatorDigest(frame)) && !remaining.size) confirmedAfter = times.length;
  }
  if (!confirmedAfter) throw new Error('Cannot locate confirmed hour in capture order');
  const confirmation: NativeReceiptEvent = { kind: 'confirmed-hour', atMs: times[confirmedAfter - 1],
    nominalCloseMs: hour.endMs, candleSha256: evaluatorDigest(native.closed) };
  const events: NativeReceiptEvent[] = [];
  let inserted = false, lastCheck = 0, lastSeen = 0;
  for (const check of plan.decisionChecks) {
    if (!check || Object.keys(check).length !== 2) throw new Error('Invalid recorded decision check');
    const { atMs, observationsSeen } = check;
    if (!validTime(atMs) || atMs < lastCheck || !Number.isSafeInteger(observationsSeen) ||
        observationsSeen < lastSeen || observationsSeen > times.length ||
        (observationsSeen > 0 && times[observationsSeen - 1] > atMs) ||
        (observationsSeen < times.length && times[observationsSeen] < atMs)) {
      throw new Error('Decision check conflicts with capture order');
    }
    if (!inserted && observationsSeen >= confirmedAfter) {
      events.push(confirmation);
      inserted = true;
    }
    events.push({ kind: 'decision-check', atMs });
    lastCheck = atMs;
    lastSeen = observationsSeen;
  }
  if (!inserted) events.push(confirmation);
  return { ...base, status: 'replayed', clock: replayNativeReceiptSlot(plan, events, asOfMs) };
}

if (import.meta.main) {
  const [capturePath, capturePin, planPath, planPin, asOf, ...extra] = Bun.argv.slice(2);
  if (capturePath === '--help' && !capturePin) {
    console.log([usage,
      'Plan JSON fields: schema ("btc-native-receipt-replay/v1"), captureSha256, nominalCloseMs, windowEndMs,',
      'maxDecisionAgeMs, attemptWindowMs, latencyMs, decisionChecks.',
      'Each recorded check is {atMs, observationsSeen}, in delivery order. observationsSeen counts capture',
      'observation rows already delivered, excluding the header and footer. Supply [] if no checks were recorded.',
      'Exit: 0 replayed, 1 non-qualifying capture, 2 invalid evidence or arguments.',
    ].join('\n'));
  }
  else try {
    if (!capturePath || !planPath || ![capturePin, planPin].every(pin => /^[a-f0-9]{64}$/.test(pin)) ||
        !/^\d+$/.test(asOf) || !validTime(Number(asOf)) || extra.length) throw new Error(usage);
    const report = replayCapture(capturePath, capturePin, planPath, planPin, Number(asOf));
    console.log(JSON.stringify(report, null, 2));
    if (report.status === 'non-qualifying') process.exitCode = 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
