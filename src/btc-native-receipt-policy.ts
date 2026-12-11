/** Offline clock contract for one UTC hour. Neither evaluator nor Paper selects it by default. */
export const BTC_NATIVE_RECEIPT_POLICY_VERSION = 'btc-native-receipt-availability/v1';

export type NativeReceiptSlot = {
  nominalCloseMs: number;
  windowEndMs: number;
  maxDecisionAgeMs: number;
  attemptWindowMs: number;
  latencyMs: number;
};

/** A confirmed-hour event is an upstream assertion: all twelve explicit closes and
 * matching hourly close are known on one uninterrupted connection. atMs is when
 * that confirmation became available locally, never the venue timestamp or a
 * backdated timestamp inferred from a later report. The digest identifies the
 * finalized candle content, independent of delivery metadata. */
export type NativeReceiptEvent =
  | { kind: 'confirmed-hour'; atMs: number; nominalCloseMs: number; candleSha256: string }
  | { kind: 'discontinuity' | 'decision-check'; atMs: number };

type Receipt = { receivedMs: number; candleSha256: string };
type Decision = Receipt & { decisionMs: number; effectiveAgeMs: number };
type SlotStatus = 'awaiting-receipt' | 'awaiting-decision' | 'decided' | 'discontinuous' | 'restated' | 'deadline' | 'stale';

export type NativeReceiptClock = {
  version: typeof BTC_NATIVE_RECEIPT_POLICY_VERSION;
  nominalCloseMs: number;
  asOfMs: number;
  receipt: Receipt | null;
  decision: Decision | null;
  invalidatedAtMs: number | null;
  latencyMs: number;
  deadlineMs: number;
  status: SlotStatus;
};

const hourMs = 3_600_000;
const validMs = (ms: number) => Number.isSafeInteger(ms) && ms >= 0 && ms <= 8.64e15;

/** Replay in recorded delivery order up to and including asOfMs. Equal timestamps
 * preserve event order; a receipt does not itself assert a scheduler ran. No
 * later check, duplicate, correction or reconnect can rewrite a decided slot. */
export function replayNativeReceiptSlot(slot: NativeReceiptSlot, events: readonly NativeReceiptEvent[], asOfMs: number): NativeReceiptClock {
  const { nominalCloseMs, windowEndMs, maxDecisionAgeMs, attemptWindowMs, latencyMs } = slot;
  if (!validMs(nominalCloseMs) || nominalCloseMs % hourMs !== 0 || !validMs(windowEndMs) ||
      windowEndMs < nominalCloseMs || !validMs(maxDecisionAgeMs) || maxDecisionAgeMs > hourMs ||
      !validMs(attemptWindowMs) || attemptWindowMs === 0 || attemptWindowMs > hourMs ||
      !validMs(latencyMs) || latencyMs >= attemptWindowMs || !validMs(asOfMs)) {
    throw new Error('Invalid native receipt clock parameters');
  }
  const deadlineMs = Math.min(windowEndMs, nominalCloseMs + attemptWindowMs);
  let receipt: Receipt | null = null;
  let decision: Decision | null = null;
  let status: SlotStatus = 'awaiting-receipt';
  let invalidatedAtMs: number | null = null;
  let previousMs = 0;
  const expire = (atMs: number) => {
    if (status !== 'awaiting-decision' && status !== 'awaiting-receipt') return;
    const staleAtMs = nominalCloseMs + maxDecisionAgeMs + 1;
    const tooLateAtMs = deadlineMs - latencyMs;
    if (atMs >= Math.min(staleAtMs, tooLateAtMs)) status = staleAtMs < tooLateAtMs ? 'stale' : 'deadline';
  };
  for (const event of events) {
    if (event.atMs > asOfMs) break;
    if (!validMs(event.atMs) || event.atMs < previousMs) throw new Error('Native receipt clock regressed or is invalid');
    previousMs = event.atMs;
    expire(event.atMs);
    if (status !== 'awaiting-decision' && status !== 'awaiting-receipt' && status !== 'decided') continue;
    switch (event.kind) {
      case 'confirmed-hour':
        if (event.nominalCloseMs !== nominalCloseMs || event.atMs < nominalCloseMs ||
            typeof event.candleSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(event.candleSha256)) {
          throw new Error('Invalid native receipt for this hour');
        }
        if (receipt && receipt.candleSha256 !== event.candleSha256) {
          status = 'restated';
          invalidatedAtMs = event.atMs;
        } else if (!receipt) {
          receipt = { receivedMs: event.atMs, candleSha256: event.candleSha256 };
          status = 'awaiting-decision';
        }
        break;
      case 'discontinuity':
        status = 'discontinuous';
        invalidatedAtMs = event.atMs;
        break;
      case 'decision-check':
        if (receipt && !decision) {
          decision = { ...receipt, decisionMs: event.atMs, effectiveAgeMs: event.atMs - nominalCloseMs };
          status = 'decided';
        }
        break;
      default:
        throw new Error('Unknown native receipt event');
    }
  }
  expire(asOfMs);
  return { version: BTC_NATIVE_RECEIPT_POLICY_VERSION, nominalCloseMs, asOfMs, receipt, decision, invalidatedAtMs, latencyMs, deadlineMs, status };
}

/** Timing only: equality at the latency cutoff fits, equality at the deadline
 * does not. Publication, quote freshness and order admission are separate. */
export function nativeReceiptAttemptClock(clock: NativeReceiptClock, submittedMs: number) {
  if (!validMs(submittedMs)) throw new Error('Invalid native receipt submission time');
  if (!clock.decision || submittedMs < clock.decision.decisionMs || submittedMs > clock.asOfMs) return null;
  // A recorded decision survives a later feed break for audit. A new submission
  // must precede the first break/revision observed in this replay prefix.
  if (clock.invalidatedAtMs !== null && submittedMs >= clock.invalidatedAtMs) return null;
  const eligibilityCutoffMs = submittedMs + clock.latencyMs;
  return eligibilityCutoffMs < clock.deadlineMs ? { submittedMs, eligibilityCutoffMs, exclusiveDeadlineMs: clock.deadlineMs } : null;
}
