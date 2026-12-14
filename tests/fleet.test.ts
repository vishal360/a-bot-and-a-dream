import { test, expect } from 'bun:test';
import { FleetManager, type FleetFeed, type FleetPaper } from '../src/fleet';
import { DecisionJournal } from '../src/journal';
import { FeedHealthGuard, feedPolicyDefaults } from '../src/feed-health';
import { StrategyRegistry } from '../src/strategies/registry';
import { breakoutV1 } from '../src/strategies/builtin';
import { researchStrategies } from '../src/strategies/research';
import { Store } from '../src/store';
import { paperAnalytics } from '../src/paper-ledger';

const marketMeta = { symbol: 'BTC', market_id: 0, supported_price_decimals: 2, supported_size_decimals: 4, min_base_amount: 0.001, min_quote_amount: 10 };
// Pin the fixture date to the harness's fixed fake clock (wall starts 2026-10-27T10:00:00Z).
// Deriving it from the real clock made this test pass only while the machine's UTC date
// was still 2026-10-27; the fleet's daily-loss logic itself was correct.
const day = '2026-10-27';

function harness(options: { paper?: any; feed?: any; fills?: any[] } = {}) {
  const store = new Store(':memory:');
  store.db.exec('CREATE TABLE IF NOT EXISTS fills (account TEXT NOT NULL, id TEXT NOT NULL, time TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(account,id))');
  for (const fill of options.fills ?? []) store.db.query('INSERT OR REPLACE INTO fills VALUES (?,?,?,?)').run('paper-mainnet', fill.id, fill.time, JSON.stringify(fill));
  const submitted: any[] = [];
  const paper: FleetPaper = {
    status: () => {
      const rows = store.db.query("SELECT payload FROM fills WHERE account='paper-mainnet' ORDER BY time,rowid").all() as { payload: string }[];
      const analytics = rows.length ? paperAnalytics(rows.map(row => JSON.parse(row.payload)), [], 10000)
        : { equity: 10000, realized: 0, positions: [], trades: [], bots: [] };
      return { markets: [marketMeta], halted: false, risk: { maxOrderNotional: 40000, maxGrossNotional: 90000, dailyLoss: 1000 },
        analytics, ...options.paper } as any;
    },
    botOrder: async (body: any) => { submitted.push(body); return { id: body.id, status: 'filled', filled: body.quantity, price: 101 }; }
  };
  const feed: FleetFeed = {
    status: () => ({ state: 'streaming', epoch: 'e1', counts: { disconnects: 0, gaps: 0, stale: 0, invalid: 0, recordingFailures: 0 },
      books: [{ market: { symbol: 'BTC', market_id: 0 }, status: 'healthy' }], stats: [{ marketId: 0, stats: { mark: 100.5 } }] }) as any,
    read: () => ({ bids: [{ price: 100, quantity: 10 }], asks: [{ price: 101, quantity: 10 }], receivedAt: new Date().toISOString(),
      stats: { mark: 100.5, index: 100, fundingRate: 0.001, last: 100 } }),
    evidence: { recentTrades: () => [] }
  };
  const journal = new DecisionJournal(store, 5000, null);
  const registry = new StrategyRegistry();
  registry.register(breakoutV1);
  for (const strategy of researchStrategies) registry.register(strategy);
  registry.register({ id: 'always-open', name: 'Always open', description: 'test stub', params: [],
    evaluate: () => ({ action: 'open', side: 'buy', rationale: 'stub open' }) });
  registry.register({ id: 'always-close', name: 'Always close', description: 'test stub', params: [],
    evaluate: () => ({ action: 'close', fraction: 1, rationale: 'stub close' }) });
  registry.register({ id: 'half-close', name: 'Half close', description: 'test stub', params: [],
    evaluate: () => ({ action: 'close', fraction: 0.5, rationale: 'stub half close' }) });
  const guard = new FeedHealthGuard(store, { ...feedPolicyDefaults, healthyResumeMs: 1000, fractionWindowMs: 60000 });
  let mono = 0, wall = Date.parse('2026-10-27T10:00:00Z');
  const fleet = new FleetManager(store, paper, feed, journal, registry, guard, {}, { mono: () => mono, wall: () => wall });
  const advance = (ms: number) => { mono += ms; wall += ms; };
  return { store, fleet, journal, submitted, advance, paper, feed, guard };
}

test('bot creation validates strategy, parameters and caps; duplicates refuse', () => {
  const { fleet } = harness();
  expect(() => fleet.create({ slug: 'BAD', strategyId: 'breakout-v1', symbol: 'BTC' })).toThrow('slug');
  expect(() => fleet.create({ slug: 'ok', strategyId: 'nope', symbol: 'BTC' })).toThrow('Unknown strategy');
  expect(() => fleet.create({ slug: 'ok', strategyId: 'breakout-v1', symbol: 'BTC', params: { lookbackSeconds: 5 } })).toThrow('lookbackSeconds');
  expect(() => fleet.create({ slug: 'ok', strategyId: 'breakout-v1', symbol: 'BTC', maxNotionalPerOrder: 90000 })).toThrow('maxNotionalPerOrder');
  expect(() => fleet.create({ slug: 'ok', strategyId: 'breakout-v1', symbol: 'BTC', leverage: 0 })).toThrow('leverage');
  fleet.create({ slug: 'alpha', strategyId: 'breakout-v1', symbol: 'BTC', maxNotionalPerOrder: 500 });
  expect(() => fleet.create({ slug: 'alpha', strategyId: 'breakout-v1', symbol: 'BTC' })).toThrow('already exists');
  const status = fleet.status();
  expect(status.bots[0].id).toBe('fleet-alpha');
  expect(status.bots[0].status).toBe('paused');
  expect(status.strategies.map((s: any) => s.id)).toContain('breakout-v1');
});

test('research candidates are visible for replay but cannot be created or smuggled into fleet automation', () => {
  const { fleet } = harness();
  for (const strategy of researchStrategies) {
    expect(fleet.status().strategies.find(s => s.id === strategy.id)?.researchOnly).toBe(true);
    expect(() => fleet.create({ slug: 'research', strategyId: strategy.id, symbol: 'BTC' })).toThrow('Research-only');
  }
  fleet.create({ slug: 'regular', strategyId: 'always-open', symbol: 'BTC' });
  expect(() => fleet.update({ id: 'fleet-regular', strategyId: researchStrategies[0].id, params: {} })).toThrow('Research-only');
});

test('automation authorization gates submissions and never survives restart', async () => {
  const { fleet, store, submitted, advance } = harness();
  fleet.create({ slug: 'auto', strategyId: 'always-open', symbol: 'BTC' });
  fleet.startBot({ id: 'fleet-auto' });
  advance(1000); await fleet.tick();
  expect(submitted).toHaveLength(0);
  expect(fleet.status().enabled).toBe(false);
  expect(() => fleet.enable({ confirm: 'yes' })).toThrow('ENABLE PAPER AUTOMATION');
  fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  advance(1000); await fleet.tick(); // guard dwell
  advance(1000); await fleet.tick();
  expect(submitted).toHaveLength(1);
  expect(submitted[0].botId).toBe('fleet-auto');
  fleet.disable();
  expect(fleet.status().enabled).toBe(false);
  // A fresh manager on the same store pauses runners and clears authorization.
  const second = new FleetManager(store, (fleet as any).paper, (fleet as any).feed, new DecisionJournal(store), new StrategyRegistry(), new FeedHealthGuard(store), {});
  expect(second.status().enabled).toBe(false);
  expect(second.status().bots[0].status).toBe('paused');
});

test('guard dwell, then breakout sizing, fill attribution and journaling work end to end', async () => {
  const { fleet, submitted, advance, journal } = harness();
  fleet.create({ slug: 'brk', strategyId: 'breakout-v1', symbol: 'BTC', maxNotionalPerOrder: 1000, maxOpenNotional: 1000, cooldownMs: 1000 });
  fleet.startBot({ id: 'fleet-brk' });
  fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  for (let i = 0; i < 34; i++) { advance(1000); await fleet.tick(); }
  expect(submitted).toHaveLength(0); // still inside the channel
  (fleet as any).feed.read = () => ({ bids: [{ price: 102, quantity: 10 }], asks: [{ price: 102.2, quantity: 10 }], receivedAt: new Date().toISOString(), stats: { mark: 102.1, index: 100, fundingRate: 0.001, last: 102 } });
  advance(1000); await fleet.tick(); // breakout proposal queues
  advance(1000); await fleet.tick(); // executes at next book
  expect(submitted).toHaveLength(1);
  const order = submitted[0];
  expect(order.side).toBe('buy');
  expect(order.botId).toBe('fleet-brk');
  expect(order.quantity).toBe(Math.floor(1000 / 102.2 * 10000) / 10000); // floored to size decimals, within notional cap
  expect(order.leverage).toBe(1);
  const bot = fleet.status().bots[0];
  expect(bot.stats.orders).toBe(1);
  expect(bot.stats.fills).toBe(1);
  expect(bot.openNotionalUsd).toBe(0); // fake paper does not persist fill rows; attribution stays executor-owned
  const decisions = journal.list({ botId: 'fleet-brk', limit: 10 }).map((r: any) => r.decision);
  expect(decisions).toContain('submit');
  expect(decisions).toContain('fill');
  expect(journal.list({ botId: 'fleet-brk', limit: 10 }).find(r => r.decision === 'submit')?.strategy_hash).toMatch(/^[a-f0-9]{64}$/);
});

test('holds retain observed evidence without claiming order admission or journaling every tick', async () => {
  const { fleet, journal, submitted, advance, feed } = harness();
  const bookTime = '2026-10-27T10:00:01.000Z';
  const originalRead = feed.read;
  feed.read = (...args) => ({
    ...originalRead(...args)!, receivedAt: bookTime, publicationTimeMs: Date.parse(bookTime), nonce: 23, epoch: 'e1'
  });
  fleet.create({ slug: 'quiet', strategyId: 'breakout-v1', symbol: 'BTC' });
  fleet.startBot({ id: 'fleet-quiet' });
  advance(1000); await fleet.tick();
  const entries = () => journal.list({ botId: 'fleet-quiet' });
  expect(entries()[0]).toMatchObject({
    decision: 'skip', inputs: { stage: 'before-proposal' }, risk_checks: [{ check: 'automation-enabled', pass: false }]
  });
  fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  for (let i = 0; i < 65; i++) { advance(1000); await fleet.tick(); }
  const holds = () => entries().filter(row => row.decision === 'hold');
  expect(holds()).toHaveLength(1);
  expect(holds()[0]).toMatchObject({
    rationale: 'Warming up: 2/30 samples',
    order_id: null,
    risk_checks: null,
    inputs: {
      evidenceVersion: 1, stage: 'strategy-proposal', action: 'hold', bookReceivedAt: bookTime,
      bookNonce: 23, bookEpoch: 'e1', bestBid: 100, bestAsk: 101, fundingRate: 0.001
    }
  });
  expect(JSON.parse(holds()[0].inputs.parameters)).toMatchObject({ lookbackSeconds: 900 });
  expect(journal.historySinceId(0)).toContainEqual(holds()[0]);
  for (let i = 0; i < 15 * 60; i++) { advance(1000); await fleet.tick(); }
  expect(holds()).toHaveLength(2);
  expect(holds()[0].rationale).toContain('Inside band');
  expect(submitted).toHaveLength(0);
  expect(journal.count('fleet-quiet', '2026-10-27T00:00:00Z')).toBe(0);
});

test('failed hold history writes roll back and retry without sampling the hold away', async () => {
  const { fleet, journal, store, advance } = harness();
  fleet.create({ slug: 'retry', strategyId: 'breakout-v1', symbol: 'BTC' });
  fleet.startBot({ id: 'fleet-retry' });
  fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  store.db.exec(`CREATE TRIGGER reject_hold_history BEFORE INSERT ON decision_history
    WHEN NEW.decision = 'hold' BEGIN SELECT RAISE(ABORT, 'fixture history failure'); END;`);
  advance(1000);
  await fleet.tick();
  expect(fleet.status().decisionEvidence).toMatchObject({
    failures: 1, lastError: { botId: 'fleet-retry', message: expect.stringContaining('fixture history failure') }
  });
  expect(journal.list().filter(row => row.decision === 'hold')).toHaveLength(0);
  store.db.exec('DROP TRIGGER reject_hold_history');
  advance(1000); await fleet.tick();
  expect(journal.list().filter(row => row.decision === 'hold')).toHaveLength(1);
  expect(journal.historySinceId(0).filter(row => row.decision === 'hold')).toHaveLength(1);
});

test('unhealthy feed blocks opens but never blocks reductions', async () => {
  const { fleet, submitted, advance, feed } = harness({ paper: { analytics: { equity: 10000, realized: 0, positions: [{ symbol: 'BTC-USD', quantity: 0.5, average: 100, leverage: 1, unrealized: 1, mark: 100.5, stale: false }], trades: [], bots: [] } } });
  fleet.create({ slug: 'mix', strategyId: 'always-close', symbol: 'BTC' });
  fleet.startBot({ id: 'fleet-mix' });
  feed.status = () => ({ state: 'reconnecting', epoch: 'e1', counts: { disconnects: 1, gaps: 0, stale: 0, invalid: 0, recordingFailures: 0 },
    books: [{ market: { symbol: 'BTC', market_id: 0 }, status: 'healthy' }], stats: [] } as any);
  fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  advance(1000); await fleet.tick();
  expect(submitted).toHaveLength(1); // close proposal executes despite unhealthy feed
  expect(submitted[0].side).toBe('sell');
  expect(submitted[0].quantity).toBe(0.5);
  // opens are refused while the guard is unhealthy
  const { fleet: openFleet, submitted: openSubmitted, feed: openFeed } = harness();
  openFleet.create({ slug: 'op', strategyId: 'always-open', symbol: 'BTC' });
  openFleet.startBot({ id: 'fleet-op' });
  openFeed.status = () => ({ state: 'streaming', epoch: 'e2', counts: { disconnects: 0, gaps: 0, stale: 0, invalid: 0, recordingFailures: 0 },
    books: [{ market: { symbol: 'BTC', market_id: 0 }, status: 'stale' }], stats: [{ marketId: 0, stats: {} }] } as any);
  openFleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  advance(1000); await openFleet.tick();
  advance(1000); await openFleet.tick();
  expect(openSubmitted).toHaveLength(0);
});

test('frequency caps, cooldowns and daily loss limits pause or skip the bot', async () => {
  const { fleet, submitted, advance, journal } = harness();
  fleet.create({ slug: 'freq', strategyId: 'always-open', symbol: 'BTC', maxOrdersPerHour: 1, cooldownMs: 1000 });
  fleet.startBot({ id: 'fleet-freq' });
  fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  advance(1000); await fleet.tick(); // guard dwell skip
  advance(1000); await fleet.tick(); // submits
  advance(1000); await fleet.tick(); // hourly cap skip
  expect(submitted).toHaveLength(1);
  const skips = journal.list({ botId: 'fleet-freq', limit: 20 }).filter((r: any) => r.decision === 'skip');
  expect(skips.some((r: any) => r.rationale.includes('frequency cap'))).toBe(true);
  const { fleet: lossFleet, advance: lossAdvance } = harness({ paper: { analytics: { equity: 10000, realized: -150, positions: [], trades: [{ botId: 'fleet-loss', time: `${day}T05:00:00.000Z`, pnl: -150 }], bots: [] } } });
  lossFleet.create({ slug: 'loss', strategyId: 'always-open', symbol: 'BTC', maxDailyLossUsd: 100 });
  lossFleet.startBot({ id: 'fleet-loss' });
  lossFleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  lossAdvance(2000); await lossFleet.tick();
  expect(lossFleet.status().bots[0].status).toBe('paused');
});

test('one net direction per market: opposite opens are refused, same-direction and closes pass', async () => {
  const { fleet, submitted, advance, journal } = harness({ paper: { analytics: { equity: 10000, realized: 0, positions: [{ symbol: 'BTC-USD', quantity: -0.5, average: 100, leverage: 1, unrealized: null }], trades: [], bots: [] } } });
  fleet.create({ slug: 'dir', strategyId: 'always-open', symbol: 'BTC' });
  fleet.startBot({ id: 'fleet-dir' });
  fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  advance(2000); await fleet.tick();
  advance(3000); await fleet.tick();
  expect(submitted).toHaveLength(0); // account is short; a buy open would reduce a sibling position
  const skips = journal.list({ botId: 'fleet-dir', limit: 20 }).filter((r: any) => r.decision === 'skip');
  expect(skips.some((r: any) => r.rationale.includes('One net direction per market'))).toBe(true);
});

test('fleet notional and deletion follow remaining cost basis after manual or bot reductions', () => {
  const open = { id: 'f1', account: 'paper-mainnet', botId: 'fleet-hold', symbol: 'BTC-USD', side: 'buy', quantity: 1, price: 100, fee: 0, multiplier: 1, source: 'paper', time: '2026-10-27T00:00:00Z', settlement: { version: 2, effect: 'open', quantityAtoms: '100000000', quoteMicros: '100000000', feeMicros: '200', leverage: 1 } };
  const { fleet, store } = harness({ fills: [open] });
  fleet.create({ slug: 'gone', strategyId: 'breakout-v1', symbol: 'BTC' });
  fleet.startBot({ id: 'fleet-gone' });
  expect(() => fleet.delete({ id: 'fleet-gone' })).toThrow('Pause the bot');
  fleet.pauseBot({ id: 'fleet-gone' });
  fleet.delete({ id: 'fleet-gone' });
  fleet.create({ slug: 'hold', strategyId: 'breakout-v1', symbol: 'BTC' });
  fleet.pauseBot({ id: 'fleet-hold' });
  const close = { ...open, id: 'f2', side: 'sell', quantity: 0.5, price: 205,
    settlement: { ...open.settlement, effect: 'reduce', quantityAtoms: '50000000', quoteMicros: '102500000' } };
  const insert = (payload: typeof close) => store.db.query('INSERT INTO fills VALUES (?,?,?,?)').run(payload.account, payload.id, payload.time, JSON.stringify(payload));
  insert(close);
  expect(fleet.status().bots[0].openNotionalUsd).toBe(50);
  expect(() => fleet.delete({ id: 'fleet-hold' })).toThrow('close its positions');
  insert({ ...close, id: 'f3', botId: 'orion', price: 50, settlement: { ...close.settlement, quoteMicros: '25000000' } });
  expect(fleet.status().bots[0].openNotionalUsd).toBe(0);
  fleet.delete({ id: 'fleet-hold' });
  expect(fleet.status().bots).toHaveLength(0);
  store.db.close();
});

// Sizing goes through src/venue-precision.ts: exact integer flooring from venue metadata (CONTEXT "Fleet rounding").
const book = (bid: number, ask: number) => () => ({ bids: [{ price: bid, quantity: 10 }], asks: [{ price: ask, quantity: 10 }],
  receivedAt: new Date().toISOString(), stats: { mark: (bid + ask) / 2, index: bid, fundingRate: 0.001, last: bid } });
const skips = (journal: DecisionJournal, botId: string) => journal.list({ botId, limit: 50 }).filter((r: any) => r.decision === 'skip')
  .map((r: any) => ({ check: r.risk_checks.at(-1).check, rationale: r.rationale }));
async function openOnce(options: { bid?: number; ask: number; maxNotionalPerOrder: number; markets?: any[] }) {
  const h = harness(options.markets ? { paper: { markets: options.markets } } : {});
  h.feed.read = book(options.bid ?? options.ask - 1, options.ask);
  h.fleet.create({ slug: 'size', strategyId: 'always-open', symbol: 'BTC', maxNotionalPerOrder: options.maxNotionalPerOrder, maxOpenNotional: 2000 });
  h.fleet.startBot({ id: 'fleet-size' });
  h.fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  for (let i = 0; i < 3; i++) { h.advance(1000); await h.fleet.tick(); }
  return { ...h, skips: skips(h.journal, 'fleet-size') };
}

test('exact sizing: budget 57 at ask 100 with 4 size decimals sizes 0.57 (float floor gave 0.5699), never above the budget', async () => {
  expect(Math.floor(57 / 100 * 10 ** 4) / 10 ** 4).toBe(0.5699); // the old float path
  const { submitted, journal } = await openOnce({ ask: 100, maxNotionalPerOrder: 57 });
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toMatchObject({ side: 'buy', quantity: 0.57 });
  expect(submitted[0].quantity * 100).toBeLessThanOrEqual(57);
  const submit = journal.list({ botId: 'fleet-size' }).find((r: any) => r.decision === 'submit')!;
  expect(submit.risk_checks.at(-1)).toMatchObject({ check: 'notional-budget', pass: true, detail: '57.00 USD' });
});

test('exact sizing keeps the quantities of ordinary budgets', async () => {
  const { submitted } = await openOnce({ ask: 101, maxNotionalPerOrder: 1000 });
  expect(submitted.map(o => o.quantity)).toEqual([9.9009]); // floor(1000 / 101) at 4 decimals, as before
});

test('orders below the venue minimum base amount are blocked, never enlarged', async () => {
  const { submitted, skips: rows } = await openOnce({ ask: 20000, maxNotionalPerOrder: 10 });
  expect(submitted).toHaveLength(0);
  expect(rows).toContainEqual({ check: 'minimum-quantity', rationale: 'Quantity below venue minimum 0.001 BTC' });
});

test('orders below the venue minimum quote amount are blocked, never enlarged', async () => {
  const { submitted, skips: rows } = await openOnce({ ask: 101, maxNotionalPerOrder: 10 }); // 0.099 * 101 = 9.999
  expect(submitted).toHaveLength(0);
  expect(rows).toContainEqual({ check: 'minimum-notional', rationale: 'Order value below venue minimum $10' });
});

test('malformed size decimals refuse as missing market metadata and submit nothing', async () => {
  for (const supported_size_decimals of ['x', 9] as const) {
    const { submitted, skips: rows } = await openOnce({ ask: 101, maxNotionalPerOrder: 1000, markets: [{ ...marketMeta, supported_size_decimals }] });
    expect(submitted).toHaveLength(0);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(row => row.check === 'market-metadata' && row.rationale === 'Market metadata unavailable')).toBe(true);
  }
});

test('a half close floors to size decimals and never exceeds the position', async () => {
  const position = { symbol: 'BTC-USD', quantity: 0.0301, average: 1000, leverage: 1, unrealized: 0, mark: 1000, stale: false };
  const { fleet, submitted, advance, feed } = harness({ paper: { analytics: { equity: 10000, realized: 0, positions: [position], trades: [], bots: [] } } });
  feed.read = book(1000, 1001);
  fleet.create({ slug: 'half', strategyId: 'half-close', symbol: 'BTC' });
  fleet.startBot({ id: 'fleet-half' });
  fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  advance(1000); await fleet.tick();
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toMatchObject({ side: 'sell', quantity: 0.015 });
  expect(submitted[0].quantity).toBeLessThanOrEqual(position.quantity);
});

test('journal queries are exposed through status for the dashboard', async () => {
  const { fleet, journal, advance } = harness();
  fleet.create({ slug: 'jr', strategyId: 'breakout-v1', symbol: 'ETH' }); // market metadata missing
  fleet.startBot({ id: 'fleet-jr' });
  fleet.enable({ confirm: 'ENABLE PAPER AUTOMATION' });
  advance(1000); await fleet.tick();
  const entries = journal.list({ botId: 'fleet-jr' });
  expect(entries.some((e: any) => e.decision === 'skip' && e.rationale.includes('Market metadata unavailable'))).toBe(true);
  expect(fleet.status().journal.length).toBeGreaterThan(0);
});
