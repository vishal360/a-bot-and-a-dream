import { expect, test } from 'bun:test';
import { btcFleetEvidenceBrief } from '../src/fleet-evidence-brief';
import { DecisionJournal } from '../src/journal';
import { Store } from '../src/store';

const time = '2026-11-29T03:00:01.000Z';
const decision = { time, botId: 'btc-rule', strategyId: 'baseline', symbol: 'BTC', decision: 'skip' as const };

test('a selected BTC decision yields bounded structured point-in-time citations without private fields', () => {
  const store = new Store(':memory:');
  try {
    const journal = new DecisionJournal(store, 100, null);
    journal.record({ ...decision, rationale: 'hidden text', inputs: { evidenceVersion: 1, stage: 'strategy-proposal', bestBid: 100,
      bestAsk: 101, positionQuantity: 0, mark: 120, fundingRate: 0.001, equityUsd: 9000, samples: 38,
      bookReceivedAt: '2026-11-29T03:00:00.900Z', statsPublicationTimeMs: Date.parse(time) + 1 },
    riskChecks: [{ check: 'spread-limit', pass: false, detail: 'hidden check text' }, { check: 'book-ready', pass: true }] });
    journal.record({ ...decision, time: '2026-11-29T03:00:01.900Z', price: 555 });
    const brief = btcFleetEvidenceBrief(journal, 1);
    expect(brief.asOf).toBe(time);
    expect(brief.answer.failedChecks).toEqual([{ evidenceId: 'fleet-decision:1:check:0:spread-limit', field: 'check:0:spread-limit', value: false }]);
    expect(brief.answer.fields.find(x => x.field === 'positionQuantity')?.fact?.value).toBe(0);
    expect(brief.answer.fields.find(x => x.field === 'bestBid')?.fact?.value).toBe(100);
    expect(brief.answer.fields.find(x => x.field === 'mark')?.fact).toBeNull();
    expect(brief.facts.every(x => x.evidenceId.startsWith('fleet-decision:1:'))).toBe(true);
    expect(JSON.stringify(brief)).not.toMatch(/hidden|9000|555/);
  } finally { store.db.close(); }
});

test('legacy rows stay readable with explicit unknown values and invalid scopes are refused', () => {
  const store = new Store(':memory:');
  try {
    const journal = new DecisionJournal(store, 100, null);
    journal.record(decision);
    journal.record({ ...decision, symbol: 'ETH' });
    journal.record({ ...decision, botId: 'agent-test', decision: 'agent-reject' });
    const brief = btcFleetEvidenceBrief(journal, 1);
    expect(brief.answer.fields.every(field => field.fact === null)).toBe(true);
    expect(brief.answer.stage).toBeNull();
    for (const id of [-1, 0, 1.5, 2, 3, 4, Number.MAX_SAFE_INTEGER]) expect(() => btcFleetEvidenceBrief(journal, id)).toThrow();
  } finally { store.db.close(); }
});

test('valid current-era stats and submission stages are cited, and future book publication is unknown', () => {
  const store = new Store(':memory:');
  try {
    const journal = new DecisionJournal(store, 100, null);
    journal.record({ ...decision, decision: 'submit', inputs: { evidenceVersion: 1, stage: 'paper-submission', bestBid: 100,
      bookReceivedAt: time, bookPublicationTimeMs: Date.parse(time) + 1, statsPublicationTimeMs: Date.parse(time) - 100,
      mark: 155, fundingRate: -0.0002 } });
    const brief = btcFleetEvidenceBrief(journal, 1);
    expect(brief.answer.stage?.value).toBe('paper-submission');
    expect(brief.answer.fields.find(x => x.field === 'bestBid')?.fact).toBeNull();
    expect(brief.answer.fields.find(x => x.field === 'mark')?.fact?.value).toBe(155);
    expect(brief.facts.find(x => x.field === 'stats-published-at')?.value).toBe('2026-11-29T03:00:00.900Z');
  } finally { store.db.close(); }
});

test('journal cutoffs require an explicit zone and exact millisecond precision before citing a quote', () => {
  const store = new Store(':memory:');
  try {
    const journal = new DecisionJournal(store, 100, null);
    const cutoff = '2026-12-01T07:00:00-05:00';
    const inputs = { evidenceVersion: 1, bestBid: 90000.1, bestAsk: 90001.2, samples: 0 };
    const receipts = [
      '2026-12-01T12:00:00.0009Z', // after the cutoff, formerly truncated
      '2026-12-01T11:59:59.995', // no zone: depends on the reader's host
      '2026-11-31T11:59:59.995Z', // silently normalized to December 1 by Date.parse
      '2026-12-01T13:00:00.000000+01:00', // same instant as the cutoff
    ];
    for (const bookReceivedAt of receipts) journal.record({ ...decision, time: cutoff, inputs: { ...inputs, bookReceivedAt } });
    for (const id of [1, 2, 3]) {
      const brief = btcFleetEvidenceBrief(journal, id);
      expect(brief.facts.map(fact => fact.field)).not.toContain('book-received-at');
      for (const field of ['bestBid', 'bestAsk']) expect(brief.answer.fields.find(row => row.field === field)?.fact).toBeNull();
      expect(brief.facts).toContainEqual({ evidenceId: `fleet-decision:${id}:samples`, field: 'samples', value: 0 });
    }
    const brief = btcFleetEvidenceBrief(journal, 4);
    expect(brief.asOf).toBe('2026-12-01T12:00:00.000Z');
    expect(brief.facts).toContainEqual({ evidenceId: 'fleet-decision:4:book-received-at', field: 'book-received-at', value: brief.asOf });
    expect(brief.answer.fields.find(row => row.field === 'bestBid')?.fact?.value).toBe(inputs.bestBid);

    for (const time of [receipts[0], receipts[1], receipts[2]]) journal.record({ ...decision, time });
    for (const id of [5, 6, 7]) expect(() => btcFleetEvidenceBrief(journal, id)).toThrow('Invalid Fleet evidence time');
  } finally { store.db.close(); }
});
