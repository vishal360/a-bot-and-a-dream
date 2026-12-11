import { expect, test } from 'bun:test';
import { fleetAnalystFixture } from '../scripts/fleet-analyst-benchmark';
import { buildFleetAnalystPacket, fleetAnalystBaseline, gradeFleetAnalyst, parseFleetAnalystPacket } from '../src/fleet-analyst-benchmark';
import { DecisionJournal } from '../src/journal';
import { sha256Hex } from '../src/paper-release-manifest';
import { Store } from '../src/store';

const dayOne = '2026-12-01T08:00:00.000Z';
const dayTwo = '2026-12-02T08:00:00.000Z';
const stamp = (time: string, offset: number) => new Date(Date.parse(time) + offset).toISOString();

function packetAt(time: string, bookReceiptOffset = -20, statsPublicationOffset = -10) {
  const store = new Store(':memory:');
  try {
    const journal = new DecisionJournal(store, 100, null);
    journal.record({ time, botId: 'test-btc', strategyId: 'synthetic', symbol: 'BTC', decision: 'hold',
      inputs: { evidenceVersion: 1, bookPublicationTimeMs: Date.parse(time) - 30,
        bookReceivedAt: stamp(time, bookReceiptOffset), statsPublicationTimeMs: Date.parse(time) + statsPublicationOffset,
        bestBid: 81000, bestAsk: 81001, mark: 81000.5, fundingRate: -0.00001, positionQuantity: -0.01, samples: 0 } });
    return parseFleetAnalystPacket(buildFleetAnalystPacket(journal, [1], 2));
  } finally { store.db.close(); }
}

test('v2 binds five numeric observations to their source clocks, including zero samples', () => {
  const packet = packetAt(dayOne);
  expect(packet.schema).toBe('algory-fleet-analyst-packet-v2');
  const baseline = fleetAnalystBaseline(packet);
  for (const [question, value, offset] of [
    ['bestBid', 81000, -20], ['bestAsk', 81001, -20], ['mark', 81000.5, -10],
    ['positionQuantity', -0.01, 0], ['samples', 0, 0],
  ] as const) {
    expect(baseline.cases[0].answers.find(answer => answer.question === question)).toEqual({
      question, status: 'known', value, citations: [`fleet-1:${question}`],
      observedAt: stamp(dayOne, offset), unit: expect.stringMatching(/\S/),
    });
  }
  // The raw websocket funding number lacks an independently established unit.
  expect(baseline.cases[0].answers).toContainEqual({ question: 'fundingRate', status: 'unknown' });
  expect(packet.cases[0].facts.some(fact => fact.field === 'fundingRate')).toBe(false);
  expect(gradeFleetAnalyst(packet, baseline)).toMatchObject({ qualityPass: true, missing: 0, unsupported: 0 });
});

test('v2 independently excludes book receipts and stats publications after the decision cutoff', () => {
  for (const [receipt, publication] of [[1, 0], [0, 1]]) {
    const packet = packetAt(dayOne, receipt, publication);
    const { answers } = fleetAnalystBaseline(packet).cases[0];
    for (const [question, offset] of [['bestBid', receipt], ['bestAsk', receipt], ['mark', publication]] as const) {
      const answer = answers.find(row => row.question === question);
      if (offset > 0) {
        expect(answer).toEqual({ question, status: 'unknown' });
        expect(packet.cases[0].facts.some(row => row.field === question)).toBe(false);
      } else {
        expect(answer).toMatchObject({ status: 'known', observedAt: dayOne });
      }
    }
  }
});

test('identical values on shifted days have distinct v2 packet hashes and refuse cross-packet replay', () => {
  const first = packetAt(dayOne), second = packetAt(dayTwo);
  const values = (packet: typeof first) => packet.cases[0].facts.filter(fact => typeof fact.value === 'number')
    .map(({ field, value, evidenceId }) => ({ field, value, evidenceId }));
  expect(values(first)).toHaveLength(5);
  expect(values(second)).toEqual(values(first));
  const replay = fleetAnalystBaseline(first);
  expect(fleetAnalystBaseline(second).packetSha256).not.toBe(replay.packetSha256);
  expect(() => gradeFleetAnalyst(second, replay)).toThrow();
});

test.each(['copied time', 'wrong unit', 'missing unit', 'missing time', 'missing both'] as const)(
  'v2 marks one otherwise correctly cited bid unsupported: %s', defect => {
    const packet = packetAt(dayTwo);
    const baseline = fleetAnalystBaseline(packet);
    const answers = baseline.cases[0].answers.map(answer => {
      if (answer.question !== 'bestBid') return answer;
      expect(answer).toMatchObject({ status: 'known', value: 81000, citations: ['fleet-1:bestBid'],
        unit: expect.stringMatching(/\S/), observedAt: stamp(dayTwo, -20) });
      const changed: Record<string, unknown> = { ...answer };
      if (defect === 'copied time') changed.observedAt = stamp(dayOne, -20);
      if (defect === 'wrong unit') changed.unit = 'count';
      if (defect === 'missing unit' || defect === 'missing both') delete changed.unit;
      if (defect === 'missing time' || defect === 'missing both') delete changed.observedAt;
      return changed;
    });
    const report = gradeFleetAnalyst(packet, { ...baseline, cases: [{ ...baseline.cases[0], answers }] });
    expect(report).toMatchObject({ qualityPass: false, unsupported: 1, missing: 0, declined: 0 });
    expect(report.cases[0].questions).toContainEqual({ question: 'bestBid', verdict: 'unsupported' });
  },
);

test('the legacy fixture still grades and reproduces the published canonical and file pins', () => {
  const packet = fleetAnalystFixture();
  const baseline = fleetAnalystBaseline(parseFleetAnalystPacket(packet));
  const fileHash = (value: unknown) => sha256Hex(JSON.stringify(value, null, 2) + '\n');
  expect(baseline.packetSha256).toBe('2589d4d02c290ce5d116374220d9141a3307420cc39a5590e576fb371144674e');
  expect(fileHash(packet)).toBe('2b1f836d7ce6c354de9a05b69633ff15201f0d4bbb6701c7ea52b5a83d671d11');
  expect(fileHash(baseline)).toBe('a9a806f0ad868c068551be8302e058ba68542ecfc913d111a1f844baac4318cc');
  expect(gradeFleetAnalyst(packet, baseline).qualityPass).toBe(true);
});
