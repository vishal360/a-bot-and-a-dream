import { writeFileSync } from 'node:fs';
import { LighterBook } from '../../upstream/src/lighter-book';
import { parseStats } from '../../upstream/src/lighter-stats';

const base = Date.UTC(2026, 0, 1), stale = 500;
const market = { symbol: 'BTC', market_id: 1, supported_price_decimals: 2, supported_size_decimals: 5 };
const clock = (ms: number, skew = 0) => ({ wall: base + ms + skew, mono: ms });
const level = (price: string) => ({ price, size: '0.05000' });
const bookFrame = (at: number, nonce: number, root = false) => ({
  timestamp: base + at, channel: 'order_book:1', type: root ? 'subscribed/order_book' : 'update/order_book',
  order_book: { code: 200, nonce, ...(root ? {} : { begin_nonce: nonce - 1 }), bids: [level('99.00')], asks: [level('101.00')] },
});
const statsFrame = (at: number) => ({
  timestamp: base + at, channel: 'market_stats:1', type: 'update/market_stats', market_stats: {
    market_id: 1, symbol: 'BTC', mark_price: '100.12', index_price: '100.10', last_trade_price: '100.07',
    funding_rate: '0.0001', current_funding_rate: '0.00012', funding_timestamp: base,
  },
});
const cases = Object.fromEntries(Object.entries({
  control: {}, collector_a_book_gap: { missingPrimary: true }, shared_book_gap: { missingPrimary: true, missingSecondary: true },
  collector_a_bad_clock: { skewPrimary: 3000 }, shared_bad_clock: { skewPrimary: 3000, skewSecondary: 3000 },
  shared_mark_missing: { missingMark: true }, shared_trade_missing: { missingTrade: true },
  reconciled_funding_missing: { funding: false }, intent_unresolved: { intentKnown: false },
}).map(([name, overrides]) => [name, { missingPrimary: false, missingSecondary: false, skewPrimary: 0, skewSecondary: 0,
  missingMark: false, missingTrade: false, funding: true, intentKnown: true, ...overrides }]));

function observe(missing: boolean, skew: number, missingMark: boolean, missingTrade: boolean) {
  const book = new LighterBook(market, stale);
  const stats = new Map<number, number>(), faults: string[] = [];
  function ingestBook(at: number, nonce: number, root = false, delta = 0) {
    try { book.apply(bookFrame(at, nonce, root), clock(at, delta)); }
    catch (error) { faults.push((error as Error).message); }
  }
  function ingestStats(at: number, delta = 0) {
    try { stats.set(at, parseStats(statsFrame(at), market, clock(at, delta), stale).mark); }
    catch (error) { faults.push((error as Error).message); }
  }
  const observed = (t: number, tradeSeen: boolean, postRoot: boolean) => {
    const mark = [...stats.entries()].filter(([tMark]) => t - tMark <= stale).at(-1)?.[1] ?? null;
    return { t, book: book.health(clock(t)).status === 'healthy', currentMark: mark, tradeSeen,
      uninterrupted: !postRoot && faults.length === 0 && !missing && !missingMark && !missingTrade };
  };
  ingestBook(0, 1, true); ingestStats(0);
  if (!missing) ingestBook(400, 2, false, skew);
  ingestBook(600, 3, false, skew);
  if (!missingMark) ingestStats(600, skew);
  const during = observed(600, !missingTrade, false);
  if (!during.book || during.currentMark === null || missingTrade) {
    book.invalidate('offline reconnect fixture');
    ingestBook(700, 4, true); ingestStats(700);
  } else {
    ingestBook(700, 4); ingestStats(700);
  }
  const after = observed(700, !missingTrade, !during.uninterrupted);
  return { during, after, faults };
}

const result = Object.fromEntries(Object.entries(cases).map(([name, o]) => {
  const a = observe(o.missingPrimary, o.skewPrimary, o.missingMark, o.missingTrade);
  const b = observe(o.missingSecondary, o.skewSecondary, o.missingMark, o.missingTrade);
  const decisions = ['during', 'after'].map(stage => {
    const x = a[stage as 'during' | 'after'], y = b[stage as 'during' | 'after'];
    const gates = o.funding && o.intentKnown;
    const sessionSound = (v: typeof x) => v.book && v.currentMark !== null && gates;
    const anyCurrent = sessionSound(x) || sessionSound(y);
    return { stage, strict: x.uninterrupted && sessionSound(x), gapAware: sessionSound(x), parallel: anyCurrent,
      tradeDependent: anyCurrent && (x.tradeSeen || y.tradeSeen), releaseContinuous: [x, y].some(v => v.uninterrupted && sessionSound(v)),
      markKnown: x.currentMark !== null || y.currentMark !== null, positionState: o.intentKnown ? 'open_known' : 'open_exposure_quantity_unknown' };
  });
  return [name, { injections: o, collectors: [a, b], decisions }];
}));
const d = (name: string, when: number) => result[name].decisions[when];
if (!d('control', 0).strict || d('collector_a_book_gap', 0).gapAware || !d('collector_a_book_gap', 0).parallel ||
    d('shared_book_gap', 0).parallel || !d('shared_book_gap', 1).gapAware || d('shared_book_gap', 1).releaseContinuous ||
    d('shared_bad_clock', 0).parallel || d('shared_mark_missing', 0).parallel || d('shared_trade_missing', 0).tradeDependent ||
    d('intent_unresolved', 1).parallel || d('reconciled_funding_missing', 1).parallel) throw new Error('Observer continuity invariant');
writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n');
console.log('observer cases:', Object.keys(result).length);
