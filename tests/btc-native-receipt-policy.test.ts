import { expect, test } from 'bun:test';
import {
  nativeReceiptAttemptClock, replayNativeReceiptSlot, type NativeReceiptEvent,
} from '../src/btc-native-receipt-policy';

const close = Date.UTC(2026, 11, 6, 13);
const slot = { nominalCloseMs: close, windowEndMs: close + 3_600_000,
  maxDecisionAgeMs: 2000, attemptWindowMs: 5000, latencyMs: 300 };
const confirmed = (afterMs: number, digest = 'a') => ({
  kind: 'confirmed-hour' as const, atMs: close + afterMs, nominalCloseMs: close, candleSha256: digest.repeat(64),
});
const check = (afterMs: number): NativeReceiptEvent => ({ kind: 'decision-check', atMs: close + afterMs });
const replay = (events: NativeReceiptEvent[], afterMs: number) => replayNativeReceiptSlot(slot, events, close + afterMs);

test('receipt, decision, and each attempt use their own clocks; the nominal deadline never slides', () => {
  const events = [check(0), confirmed(400), confirmed(500), check(700), check(800)];
  const result = replay(events, 5000);
  expect(result).toMatchObject({ version: 'btc-native-receipt-availability/v1', status: 'decided',
    decision: { receivedMs: close + 400, decisionMs: close + 700, effectiveAgeMs: 700 }, deadlineMs: close + 5000 });
  expect(nativeReceiptAttemptClock(result, close + 699)).toBeNull();
  expect(nativeReceiptAttemptClock(result, close + 700)?.eligibilityCutoffMs).toBe(close + 1000);
  expect(nativeReceiptAttemptClock(result, close + 4699)?.eligibilityCutoffMs).toBe(close + 4999);
  expect(nativeReceiptAttemptClock(result, close + 4700)).toBeNull();
  expect(nativeReceiptAttemptClock(replay(events, 700), close + 701)).toBeNull();
});

test('at the same millisecond only earlier delivered receipts are visible to a decision check', () => {
  expect(replay([check(400), confirmed(400)], 400).status).toBe('awaiting-decision');
  expect(replay([confirmed(400), check(400)], 400).status).toBe('decided');
  expect(replay([confirmed(2000), check(2000)], 2000).status).toBe('decided');
  expect(replay([confirmed(400), check(2001)], 9000)).toMatchObject({ status: 'stale', decision: null });
  expect(replay([confirmed(2001), check(2001)], 9000)).toMatchObject({ status: 'stale', decision: null });
});

test('missing and late confirmations cannot move a window-end deadline', () => {
  const shorter = { ...slot, windowEndMs: close + 1000 };
  expect(replayNativeReceiptSlot(shorter, [], close + 699).status).toBe('awaiting-receipt');
  for (const events of [[], [confirmed(700), check(700)], [confirmed(500), check(700)]]) {
    expect(replayNativeReceiptSlot(shorter, events, close + 900)).toMatchObject({
      status: 'deadline', decision: null, deadlineMs: close + 1000,
    });
  }
});

test('later corrections and reconnects cannot manufacture, replace or backdate a decision', () => {
  const reconnect: NativeReceiptEvent = { kind: 'discontinuity', atMs: close + 600 };
  for (const [event, status] of [[reconnect, 'discontinuous'], [confirmed(600, 'b'), 'restated']] as const) {
    const events = [confirmed(500), event, confirmed(700), check(800)];
    expect(replay(events, 499)).toEqual(replay([], 499));
    expect(replay(events, 599)).toEqual(replay(events.slice(0, 1), 599));
    expect(replay(events, 800)).toMatchObject({ status, decision: null });
    const decided = [confirmed(500), check(500)];
    expect(replay([...decided, event, check(800)], 800).decision).toEqual(replay(decided, 500).decision);
  }
});

test('a decided slot keeps its first decision but refuses new attempts after continuity loss or restatement', () => {
  const prefix = [confirmed(500), check(500)];
  for (const fault of [confirmed(600, 'b'), { kind: 'discontinuity', atMs: close + 600 } as const]) {
    const result = replay([...prefix, fault, confirmed(700), check(800)], 800);
    expect(result.decision).toEqual(replay(prefix, 500).decision);
    expect(result.invalidatedAtMs).toBe(close + 600);
    expect(nativeReceiptAttemptClock(result, close + 599)?.submittedMs).toBe(close + 599);
    expect(nativeReceiptAttemptClock(result, close + 600)).toBeNull();
    expect(nativeReceiptAttemptClock(result, close + 800)).toBeNull();
    expect(nativeReceiptAttemptClock(replay(prefix, 600), close + 600)).not.toBeNull();
  }
  const duplicate = replay([...prefix, confirmed(600), check(700)], 800);
  expect(duplicate).toMatchObject({ status: 'decided', invalidatedAtMs: null, decision: { decisionMs: close + 500 } });
});

test('rejects receipt-clock regression, wrong-hour receipts, and invalid timing', () => {
  expect(() => replay([confirmed(600), check(599)], 700)).toThrow('regressed');
  expect(() => replay([confirmed(-1)], 0)).toThrow('Invalid native receipt');
  expect(() => replay([{ ...confirmed(0), nominalCloseMs: close - 3_600_000 }], 0)).toThrow('this hour');
  expect(() => replayNativeReceiptSlot({ ...slot, latencyMs: 5000 }, [], close)).toThrow('parameters');
});
