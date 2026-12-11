import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBtcResearchReplay } from '../src/btc-research-replay';

const fromMs = Date.parse('2026-11-28T00:00:00Z');
const dayMs = 86_400_000, intervalMs = 300_000;
const exitMs = fromMs + 35 * 60_000;
const neverAuthorized = { strategyScored: false, ordersAuthorized: false };
function fixture() {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-replay-'));
  const days = Array.from({ length: 7 }, (_, index) => new Date(fromMs + index * dayMs).toISOString().slice(0, 10));
  const candle = (openTime: number) => ({ openTime, closeTime: openTime + intervalMs - 1, open: 100, high: 101, low: 99, close: 100 });
  const clocks = (receiptGapsOverLimit: number, publicationClocksOutsideTolerance: number) => ({ receiptGapsOverLimit, publicationClocksOutsideTolerance });
  const raw = {
    candles: [candle(fromMs - intervalMs), candle(fromMs), candle(fromMs + 2 * intervalMs)],
    weekly: {
      schema: 'algory-lighter-week-recovery-diagnostic-v1', market: 1,
      authority: { ...neverAuthorized, developmentOnly: true, independentlyCorroborated: false, originalCoverageRevised: false },
      daily: Object.fromEntries(days.map(day => [day, {}])), scheduledDecisions: 2016, originalCovered: 2014, originalExclusions: 2,
      freshSameRootThroughoutLookback: 1, bothEndpointsReconstructed: 1,
      decisions: [
        { timeMs: fromMs + intervalMs, date: days[0], bothEndpointsReconstructed: true, freshSameRootThroughoutLookback: true, originalReasons: ['receipt-gap'], largestGapNs: 1_500_000_000 },
        { timeMs: fromMs + dayMs, date: days[0], bothEndpointsReconstructed: false, freshSameRootThroughoutLookback: false, originalReasons: ['anchor:stale'], largestGapNs: 0 },
      ],
    },
    exits: {
      schema: 'algory-lighter-recovery-matrix-v1', market: 1, delayNs: 700_000_000, deadlineNs: 2_500_000_000,
      authority: { ...neverAuthorized, productionPolicyChanged: false, holdingCoverageQualified: false, fillsAdded: 0 },
      exits: [{
        exitUtc: '2026-11-28T06:05:00+05:30',
        strict: { reference: null, delayedQuote: null },
        diagnostic: { reference: { receiptOffsetNs: -20_000_000 }, delayedQuote: { receiptOffsetNs: 740_000_000 } },
      }],
    },
    holding: {
      schema: 'algory-lighter-holding-source-reconciliation-v1', market: 1,
      authority: { ...neverAuthorized, executionCoverageQualified: false, fillsAdded: 0, settlementVerified: false },
      alternate: { decisions: [{ decisionMs: exitMs - 1_800_000 }, { decisionMs: exitMs }], holdingClocks: clocks(2, 204) },
      independent: { sameStrictRoot: true, holdingClocks: clocks(0, 0) },
      comparison: { exactTopFive: 5396, sharedEndingNonces: 5396, differentTopFive: 0 },
    },
  };
  function retain(key: keyof typeof raw) {
    const path = key + '.json', bytes = Buffer.from(JSON.stringify(raw[key]));
    writeFileSync(join(dir, path), bytes);
    return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  const anchors = { candles: retain('candles'), weekly: retain('weekly'), exits: retain('exits'), holding: retain('holding') };
  return { dir, raw, anchors, retain, read: () => readBtcResearchReplay(dir, anchors), clean: () => rmSync(dir, { recursive: true, force: true }) };
}

test('replay preserves missing candles, original clock coverage and cross-tape differences', () => {
  const input = fixture();
  try {
    const result = input.read();
    expect(result).toMatchObject({ status: 'verified-record', executionQualified: false, scheduled: 2016, officialCovered: 2014 });
    if (result.status !== 'verified-record') throw new Error(result.status);
    expect(result.candles.map(candle => candle.timeMs)).toEqual([fromMs, fromMs + 2 * intervalMs]);
    expect(result.events.map(event => event.category)).toEqual(['recovery-candidate', 'missing-endpoint']);
    expect(result.exits).toEqual([{ timeMs: exitMs, reconstructedReference: true, delayedOffsetNs: 740_000_000 }]);
    expect(result.holding).toMatchObject({
      exitMs, sharedStates: 5396, exactStates: 5396,
      alternate: { receiptGaps: 2, publicationBreaches: 204 }, independent: { receiptGaps: 0, publicationBreaches: 0 },
    });
    expect(result.evidence.exits).toBe(input.anchors.exits.sha256);
    expect(JSON.stringify(result)).not.toContain('.json');
  } finally { input.clean(); }
});

test('replay omits evidence when an input changes or is absent', () => {
  const input = fixture();
  try {
    const target = join(input.dir, input.anchors.weekly.path);
    appendFileSync(target, '\n');
    expect(input.read()).toEqual({ status: 'invalid', symbol: 'BTC', marketId: 1, venue: 'Lighter', intervalMs, executionQualified: false });
    unlinkSync(target);
    expect(input.read()).toEqual({ status: 'missing', symbol: 'BTC', marketId: 1, venue: 'Lighter', intervalMs, executionQualified: false });
  } finally { input.clean(); }
});

test('replay rejects internally inconsistent evidence even with matching input digests', () => {
  const input = fixture();
  try {
    input.raw.exits.exits[0].diagnostic.delayedQuote.receiptOffsetNs = 699_999_999;
    input.anchors.exits = input.retain('exits');
    expect(input.read().status).toBe('invalid');
    input.raw.exits.exits[0].diagnostic.delayedQuote.receiptOffsetNs = 740_000_000;
    input.raw.exits.exits[0].diagnostic.reference.receiptOffsetNs = 0;
    input.anchors.exits = input.retain('exits');
    expect(input.read().status).toBe('invalid');
    input.raw.exits.exits[0].diagnostic.reference.receiptOffsetNs = -20_000_000;
    input.anchors.exits = input.retain('exits');
    input.raw.weekly.authority.originalCoverageRevised = true;
    input.anchors.weekly = input.retain('weekly');
    expect(input.read().status).toBe('invalid');
    input.raw.weekly.authority.originalCoverageRevised = false;
    input.raw.weekly.decisions[1].date = '2026-11-29';
    input.anchors.weekly = input.retain('weekly');
    expect(input.read().status).toBe('invalid');
  } finally { input.clean(); }
});
