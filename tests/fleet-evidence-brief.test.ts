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
