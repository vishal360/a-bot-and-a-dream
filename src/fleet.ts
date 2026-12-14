import { btcPaperAccountContext } from './fleet-btc-deployment';
import type { Store } from './store';
import type { FeedHealthGuard } from './feed-health';
import type { DecisionEntry, DecisionInput, DecisionJournal, RiskCheck } from './journal';
import { artifactHash, type StrategyRegistry } from './strategies/registry';
import { validateParams, midPrice, type StrategyContext, type StrategyProposal } from './strategies/types';
import type { PublicTrade } from './lighter-trades';
import { leverageLimit } from './paper';
import type { PromotionGate } from './promotion';
import { setPaperAutomationEnabled } from './paper-automation-authorization';
import { atomsToDecimal, budgetQuantityAtoms, precisionFromMarket, roundOrder, scaleQuantityAtoms } from './venue-precision';

type PaperStatus = Omit<ReturnType<import('./paper').Paper['status']>, 'analytics'> & {
  analytics: ReturnType<import('./paper').Paper['summary']>;
};
export type PaperSubmitResult = { id: string; status: string; filled?: number; price?: number; error?: string; observationId?: string };
export interface FleetPaper {
  status(): PaperStatus;
  botOrder(body: Parameters<import('./paper').Paper['botOrder']>[0]): Promise<PaperSubmitResult>;
}
export interface FleetFeed {
  status(): Parameters<FeedHealthGuard['sample']>[0];
  read(marketId: number, limit?: number): {
    bids: { price: number; quantity: number }[]; asks: { price: number; quantity: number }[];
    receivedAt?: string | null; publicationTimeMs?: number | null; epoch?: string; nonce?: number | null;
    stats?: { mark: number; index: number; fundingRate: number | null; last: number | null; publicationTimeMs?: number } | null;
  } | null;
  evidence?: { recentTrades(marketId: number, limit?: number): PublicTrade[] } | null;
}

export type FleetBot = {
  id: string; name: string; strategyId: string; params: Record<string, number>; symbol: string; leverage: number;
  maxNotionalPerOrder: number; maxOpenNotional: number; maxOrdersPerHour: number; cooldownMs: number; maxDailyLossUsd: number;
  status: 'paused' | 'running' | 'halted'; createdAt: string;
  stats: { orders: number; fills: number; rejected: number; lastDecisionAt: string | null; lastError: string | null };
};

const SLUG = /^[a-z0-9][a-z0-9-]{1,30}$/;
const SYMBOL = /^[A-Za-z0-9._/-]{1,80}$/;
const HOLD_REPEAT_MS = 15 * 60_000;
const HOLD_TRANSITION_MS = 60_000;
type SkipEvidence = { inputs?: DecisionInput; strategyHash?: string; checks?: RiskCheck[]; throttleMs?: number };
const money = (v: unknown, key: string, min: number, max: number) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`Invalid ${key}: expected ${min}–${max}`);
  return v;
};

/** Multi-bot paper automation on the single shared paper authority. Bots propose; the
 *  executor disposes: every order goes through the same reservations, risk limits and
 *  halts as manual orders. Automation authorization never survives a restart. */
export class FleetManager {
  private bots: FleetBot[];
  private windows = new Map<string, { time: string; mid: number }[]>();
  private submitTimes = new Map<string, number[]>();
  private lastSubmitAt = new Map<string, number>();
  private lastSkipJournal = new Map<string, Map<string, number>>();
  private lastHoldJournal = new Map<string, { mono: number; ongoing: boolean }>();
  private evidenceFailures = 0;
  private lastEvidenceError: { botId: string; time: string; message: string } | null = null;
  private tickBusy = false;
  private nowMono = 0;
  private submitBusy = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastGuardPersist = 0;

  constructor(private store: Store, private paper: FleetPaper, private feed: FleetFeed,
    private journal: DecisionJournal, private registry: StrategyRegistry, private guard: FeedHealthGuard,
    private hooks: { onWatchChange?: () => void } = {},
    private clock: { mono: () => number; wall: () => number } = { mono: () => performance.now(), wall: () => Date.now() },
    private promotion: PromotionGate | null = null) {
    this.bots = store.get('fleet') ?? [];
    for (const bot of this.bots) bot.status = 'paused'; // Restart never resumes a runner automatically.
    // Automation authorization is an operator action per session, never persisted trust.
    if (store.get('fleetEnabled')) { setPaperAutomationEnabled(store, 'fleet', false); store.audit('FLEET_AUTOMATION_OFF', 'Restart cleared fleet automation authorization'); }
    this.save();
  }

  private save() { this.store.set('fleet', this.bots); }
  private bot(id: string) { return this.bots.find(b => b.id === id); }

  start(intervalMs = 1000) {
    if (this.timer) return;
    if (!Number.isInteger(intervalMs) || intervalMs < 250 || intervalMs > 60000) throw new Error('Invalid fleet tick interval');
    this.timer = setInterval(() => { void this.tick().catch(() => {}); }, intervalMs);
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** One deterministic fleet cycle: guard sample, window update, one bounded submission.
   *  Public for tests and manual inspection; start() just calls this on an interval. */
  async tick() {
    if (this.tickBusy) return;
    this.tickBusy = true;
    try {
      const mono = this.nowMono = this.clock.mono(), wall = this.clock.wall();
      const { transition } = this.guard.sample(this.feed.status(), mono, wall);
      if (transition) {
        const detail = `feed ${transition.from} → ${transition.to}${transition.reason ? `: ${transition.reason}` : ''}`;
        this.store.audit(transition.to === 'healthy' ? 'FLEET_FEED_RESUME' : 'FLEET_FEED_PAUSE', detail);
        for (const bot of this.bots.filter(b => b.status === 'running')) {
          this.journal.record({ time: new Date(wall).toISOString(), botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol,
            decision: transition.to === 'healthy' ? 'guard-resume' : 'guard-pause', rationale: detail });
        }
      }
      if (wall - this.lastGuardPersist > 60000) { this.guard.persist(); this.lastGuardPersist = wall; }
      const snapshot = this.paper.status();
      this.updateWindows(snapshot, wall);
      this.recordSparklines(snapshot, wall);
      if (!this.store.get('fleetEnabled')) {
        for (const bot of this.bots.filter(b => b.status === 'running')) {
          this.skip(bot, 'automation-enabled', 'Fleet automation is disabled', { throttleMs: 60000 });
        }
        return;
      }
      // Total-equity loss brake (review P0-05): unlike per-bot closing-leg stops, this
      // sees UNREALIZED losses. Tripping blocks NEW entries fleet-wide; protective
      // close proposals from strategies are unaffected (they reduce exposure).
      const brake = this.checkEquityBrake(snapshot, wall);
      for (const bot of this.bots.filter(b => b.status === 'running')) {
        const ordersBefore = bot.stats.orders;
        await this.step(bot, snapshot, brake);
        // step awaits the matcher and clears submitBusy before returning. Stop after
        // an attempted submission so sibling closes cannot reuse a stale net position.
        if (bot.stats.orders !== ordersBefore) break;
      }
    } finally { this.tickBusy = false; }
  }

  private updateWindows(snapshot: PaperStatus, wall: number) {
    const live = new Set<string>();
    for (const bot of this.bots) {
      const market = snapshot.markets.find((m: any) => m.symbol === bot.symbol);
      if (!market) continue;
      live.add(bot.id);
      const quote = this.feed.read(market.market_id, 1);
      if (!quote || !quote.stats) continue;
      const mid = midPrice({ bids: quote.bids, asks: quote.asks, time: quote.receivedAt ?? null });
      if (mid === null) continue;
      const samples = this.windows.get(bot.id) ?? [];
      const last = samples.at(-1);
      if (!last || wall - Date.parse(last.time) >= 1000) {
        samples.push({ time: new Date(wall).toISOString(), mid });
        if (samples.length > 3600) samples.shift();
        this.windows.set(bot.id, samples);
      }
    }
    for (const id of [...this.windows.keys()]) if (!live.has(id)) this.windows.delete(id);
  }

  private interruptHold(botId: string) {
    const previous = this.lastHoldJournal.get(botId);
    if (previous) previous.ongoing = false;
  }

  /** These observations cannot submit an order. A failed diagnostic write should
   *  leave its sample eligible for retry and allow other bots to be evaluated. */
  private recordDiagnostic(entry: DecisionEntry) {
    try {
      this.journal.record(entry);
      return true;
    } catch (error) {
      this.evidenceFailures++;
      this.lastEvidenceError = { botId: entry.botId, time: entry.time, message: String(error).slice(0, 200) };
      return false;
    }
  }

  private skip(bot: FleetBot, check: string, reason: string, evidence: SkipEvidence = {}) {
    this.interruptHold(bot.id);
    const prior = this.lastSkipJournal.get(bot.id) ?? new Map<string, number>();
    if (this.nowMono - (prior.get(check) ?? -Infinity) < (evidence.throttleMs ?? 30_000)) return;
    const wall = new Date(this.clock.wall()).toISOString();
    if (!this.recordDiagnostic({ time: wall, botId: bot.id, strategyId: bot.strategyId, strategyHash: evidence.strategyHash,
      symbol: bot.symbol, decision: 'skip', rationale: reason.slice(0, 500),
      inputs: evidence.inputs ?? { evidenceVersion: 1, stage: 'before-proposal' },
      riskChecks: [...(evidence.checks ?? []), { check, pass: false }] })) return;
    prior.set(check, this.nowMono);
    this.lastSkipJournal.set(bot.id, prior);
    bot.stats.lastDecisionAt = wall;
    if (!bot.stats.lastError) bot.stats.lastError = reason;
  }

  private recordHold(bot: FleetBot, wall: string, rationale: string, inputs: DecisionInput) {
    const previous = this.lastHoldJournal.get(bot.id);
    if (previous && this.nowMono - previous.mono < (previous.ongoing ? HOLD_REPEAT_MS : HOLD_TRANSITION_MS)) return;
    if (!this.recordDiagnostic({ time: wall, botId: bot.id, strategyId: bot.strategyId,
      strategyHash: artifactHash(this.registry.get(bot.strategyId)), symbol: bot.symbol, decision: 'hold',
      rationale: rationale.slice(0, 500), inputs })) return;
    this.lastHoldJournal.set(bot.id, { mono: this.nowMono, ongoing: true });
  }

  private async step(bot: FleetBot, snapshot: PaperStatus, brake: { tripped: boolean; detail: string }) {
    const now = this.clock.wall(), wall = new Date(now).toISOString();
    const market = snapshot.markets.find((m: any) => m.symbol === bot.symbol);
    if (!market) return this.skip(bot, 'market-metadata', 'Market metadata unavailable');
    const precisionVerdict = precisionFromMarket(market);
    if (!precisionVerdict.ok) return this.skip(bot, 'market-metadata', 'Market metadata unavailable');
    const precision = precisionVerdict.precision;
    // A loss stop denies new entries, but must leave an already-running bot able
    // to propose protective reductions while there is a valid net position.
    const position = snapshot.analytics.positions.find((p: any) => p.symbol === `${bot.symbol}-USD`) ?? null;
    const hasPosition = !!position && Number.isFinite(position.quantity) && position.quantity !== 0;
    const dayRealized = snapshot.analytics.trades.filter((t: any) => t.botId === bot.id && t.time.slice(0, 10) === wall.slice(0, 10)).reduce((s: number, t: any) => s + t.pnl, 0);
    const dailyLoss = dayRealized <= -bot.maxDailyLossUsd;
    if (dailyLoss && !hasPosition) {
      this.interruptHold(bot.id);
      bot.status = 'paused'; bot.stats.lastError = `Daily loss limit: ${dayRealized.toFixed(2)} USD`;
      this.save(); this.store.audit('FLEET_BOT_DAILY_LOSS', `${bot.id}: ${dayRealized.toFixed(2)} USD realized today; bot paused`);
      this.journal.record({ time: wall, botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol, decision: 'bot-pause', rationale: bot.stats.lastError });
      return;
    }
    const strategy = this.registry.get(bot.strategyId);
    const quote = this.feed.read(market.market_id);
    if (!quote) return this.skip(bot, 'executable-book', 'No validated executable book');
    const trades = this.feed.evidence ? this.feed.evidence.recentTrades(market.market_id, 100) : [];
    const ctx: StrategyContext = {
      symbol: bot.symbol,
      book: { bids: quote.bids, asks: quote.asks, time: quote.receivedAt ?? null },
      stats: quote.stats ? { mark: quote.stats.mark, index: quote.stats.index, fundingRate: quote.stats.fundingRate, last: quote.stats.last } : null,
      trades, window: this.windows.get(bot.id) ?? [], params: bot.params,
      position: position ? { quantity: position.quantity, average: position.average, leverage: position.leverage, unrealized: position.unrealized } : null,
      equityUsd: snapshot.analytics.equity, now: wall
    };
    let proposal: StrategyProposal;
    try { proposal = strategy.evaluate(ctx); }
    catch (error) { return this.skip(bot, 'strategy-evaluation', `Strategy evaluation failed: ${(error as Error).message}`); }
    bot.stats.lastDecisionAt = wall;
    const inputs: DecisionInput = {
      evidenceVersion: 1, stage: 'strategy-proposal', action: proposal.action, parameters: JSON.stringify(bot.params),
      bookReceivedAt: quote.receivedAt ?? null, bookPublicationTimeMs: quote.publicationTimeMs ?? null,
      marketId: market.market_id, bookEpoch: quote.epoch ?? null, bookNonce: quote.nonce ?? null,
      bestBid: quote.bids[0]?.price ?? null, bestAsk: quote.asks[0]?.price ?? null,
      mid: midPrice(ctx.book), spread: quote.asks[0] && quote.bids[0] ? quote.asks[0].price - quote.bids[0].price : null,
      mark: ctx.stats?.mark ?? null, fundingRate: ctx.stats?.fundingRate ?? null,
      statsPublicationTimeMs: quote.stats?.publicationTimeMs ?? null,
      positionQuantity: position?.quantity ?? 0, equityUsd: ctx.equityUsd, samples: ctx.window.length
    };
    if (proposal.action === 'hold') return this.recordHold(bot, wall, proposal.rationale, inputs);
    this.interruptHold(bot.id);
    const strategyHash = artifactHash(strategy);
    const evidence = { inputs, strategyHash };
    const blocked = (check: string, reason: string, options: Omit<SkipEvidence, 'inputs' | 'strategyHash'> = {}) =>
      this.skip(bot, check, reason, { ...evidence, ...options });
    // Exempt only a verified reduction from entry gates, never from the operator's
    // session authorization or pause. Validate before choosing a side/dereferencing.
    if (proposal.action !== 'open' && proposal.action !== 'close') return blocked('strategy-action', 'Invalid strategy action');
    if (bot.status !== 'running' || !this.store.get('fleetEnabled')) return blocked('automation-enabled', 'Fleet automation is disabled or bot is paused');
    if (proposal.action === 'close') {
      if (!hasPosition) return blocked('position-available', 'Nothing valid to close');
      if (!Number.isFinite(proposal.fraction) || proposal.fraction <= 0 || proposal.fraction > 1) return blocked('close-fraction', 'Invalid close fraction');
    }
    if (proposal.action === 'open' && strategy.researchOnly) return blocked('fleet-strategy-eligible', 'Research-only strategy cannot open automated paper exposure');
    if (proposal.action === 'open' && dailyLoss) return blocked('daily-loss', `Daily loss limit: ${dayRealized.toFixed(2)} USD; new entries blocked`);
    if (proposal.action === 'open' && brake.tripped) return blocked('equity-brake', `equity loss brake: ${brake.detail}`, { throttleMs: 60000 });
    if (proposal.action === 'open' && this.promotion && !this.promotion.allows(strategy, bot.params)) {
      return blocked('research-promotion', `Strategy config is not promoted by the research gate (${this.promotion.describe().mode})`);
    }
    if (proposal.action === 'open' && !this.guard.verdict(this.nowMono).allowed) {
      return blocked('feed-guard', `Feed guard: ${this.guard.verdict(this.nowMono).reason}`);
    }
    if (proposal.action === 'open' && !this.store.get('fleetEnabled')) {
      return blocked('automation-enabled', 'Fleet automation is disabled');
    }
    // One net direction per market: bots and manual orders share the account's single
    // net position, so an opposite open would silently reduce a sibling's exposure.
    if (proposal.action === 'open' && position && ((proposal.side === 'buy') !== (position.quantity > 0))) {
      return blocked('net-direction', `One net direction per market: position is ${position.quantity > 0 ? 'long' : 'short'}; close it before opening the opposite side`);
    }
    const frequency = this.submitTimes.get(bot.id)?.filter(t => now - t < 3600000).length ?? 0;
    if (proposal.action === 'open' && frequency >= bot.maxOrdersPerHour) {
      return blocked('order-frequency', `Order frequency cap: ${frequency}/${bot.maxOrdersPerHour} in the last hour`);
    }
    if (proposal.action === 'open' && now - (this.lastSubmitAt.get(bot.id) ?? 0) < bot.cooldownMs) {
      return blocked('cooldown', `Cooldown ${bot.cooldownMs}ms between submissions`);
    }
    const botPnl = snapshot.analytics.bots.find(b => b.botId === bot.id);
    const side = proposal.action === 'open' ? proposal.side : (position!.quantity > 0 ? 'sell' : 'buy');
    const bestPrice = side === 'buy' ? quote.asks[0]?.price : quote.bids[0]?.price;
    if (!Number.isFinite(bestPrice) || bestPrice <= 0) return blocked('executable-price', 'No validated executable price');
    const sizeDecimals = precision.sizeDecimals;
    let atoms: bigint;
    const riskChecks = [
      { check: 'feed-guard', pass: proposal.action === 'close' || this.guard.verdict(this.nowMono).allowed,
        detail: proposal.action === 'close' ? 'Entry check does not apply to reductions' : undefined },
      { check: 'automation-enabled', pass: !!this.store.get('fleetEnabled') },
      { check: 'daily-loss', pass: proposal.action === 'close' || !dailyLoss, detail: `${dayRealized.toFixed(2)} / -${bot.maxDailyLossUsd} USD; reductions exempt` },
      { check: 'equity-brake', pass: proposal.action === 'close' || !brake.tripped, detail: brake.detail }
    ];
    // Exact integer flooring from venue metadata (CONTEXT "Fleet rounding"): may be one atom above the old float floor, never above the budget.
    if (proposal.action === 'open') {
      const budget = Math.min(bot.maxNotionalPerOrder, Math.max(0, bot.maxOpenNotional - (botPnl?.openNotionalUsd ?? 0)));
      if (budget < 10) return blocked('notional-budget', 'Per-bot notional budget exhausted', { checks: riskChecks });
      try { atoms = budgetQuantityAtoms(budget, bestPrice, sizeDecimals); }
      catch { return blocked('executable-price', 'No validated executable price'); }
    } else {
      try { atoms = scaleQuantityAtoms(Math.abs(position!.quantity), proposal.fraction, sizeDecimals); }
      catch { return blocked('reduction-quantity', 'Invalid reduction quantity', { checks: riskChecks }); }
      if (Number(atomsToDecimal(atoms, sizeDecimals)) > Math.abs(position!.quantity)) return blocked('reduction-quantity', 'Invalid reduction quantity', { checks: riskChecks });
    }
    const rounded = roundOrder({ side, quantity: atomsToDecimal(atoms, sizeDecimals), referencePrice: bestPrice }, precision);
    if (!rounded.ok) {
      if (rounded.reason === 'minimum-notional') return blocked('minimum-notional', `Order value below venue minimum $${market.min_quote_amount}`, { checks: riskChecks });
      if (rounded.reason === 'invalid-price') return blocked('executable-price', 'No validated executable price');
      return blocked('minimum-quantity', `Quantity below venue minimum ${market.min_base_amount} ${bot.symbol}`, { checks: riskChecks });
    }
    const quantity = Number(rounded.quantity);
    const leverage = Math.max(1, Math.min(bot.leverage, leverageLimit(market)));
    const orderId = crypto.randomUUID();
    bot.stats.orders++; this.save();
    this.journal.record({ time: wall, botId: bot.id, strategyId: bot.strategyId, strategyHash, symbol: bot.symbol,
      decision: 'submit', side, quantity, price: bestPrice, rationale: proposal.rationale, inputs: { ...inputs, stage: 'paper-submission' },
      riskChecks: [...riskChecks, { check: 'notional-budget', pass: true, detail: `${(quantity * bestPrice).toFixed(2)} USD` }], orderId });
    const beforeRealized = botPnl?.realized ?? 0;
    this.submitBusy = true;
    try {
      const result = await this.paper.botOrder({ id: orderId, symbol: bot.symbol, side, quantity, leverage, botId: bot.id, reason: proposal.rationale.slice(0, 200) });
      const outcomeInputs = { evidenceVersion: 1, stage: 'paper-outcome', paperStatus: result.status, observationId: result.observationId ?? null };
      this.submitTimes.set(bot.id, [...(this.submitTimes.get(bot.id) ?? []).slice(-200), now]);
      this.lastSubmitAt.set(bot.id, now);
      const filled = result.status === 'filled' || result.status === 'partial-canceled';
      bot.stats.lastError = result.error ?? null;
      if (filled) {
        bot.stats.fills++;
        const fresh = this.paper.status();
        const after = fresh.analytics.bots.find((b: any) => b.botId === bot.id)?.realized ?? beforeRealized;
        const delta = after - beforeRealized;
        if (delta !== 0) this.journal.record({ time: new Date().toISOString(), botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol,
          decision: result.status === 'partial-canceled' ? 'partial' : 'fill', side, quantity: result.filled ?? 0, price: result.price ?? null,
          rationale: `${proposal.rationale} · realized Δ ${delta.toFixed(2)} USD (closing-leg attribution)`.slice(0, 500), inputs: outcomeInputs, orderId: result.id });
        else this.journal.record({ time: new Date().toISOString(), botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol,
          decision: result.status === 'partial-canceled' ? 'partial' : 'fill', side, quantity: result.filled ?? 0, price: result.price ?? null, rationale: proposal.rationale, inputs: outcomeInputs, orderId: result.id });
      } else {
        bot.stats.rejected++;
        this.journal.record({ time: new Date().toISOString(), botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol,
          decision: 'reject', side, quantity, rationale: proposal.rationale, error: result.error ?? result.status, inputs: outcomeInputs, orderId: result.id });
      }
    } catch (error) {
      bot.stats.rejected++; bot.stats.lastError = (error as Error).message;
      this.journal.record({ time: new Date().toISOString(), botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol,
        decision: 'reject', side, quantity, rationale: proposal.rationale, error: (error as Error).message, orderId });
    } finally {
      this.submitBusy = false;
      this.save();
    }
  }

  /** Per-bot realized-PnL sparkline series, sampled at most once per minute per bot and
   *  bounded to the last 288 points (~5h). Closing-leg attribution only - the same
   *  honest number the fleet table shows, just over time. Runs even while automation
   *  is disabled so the trend survives pause/resume. */
  private recordSparklines(snapshot: PaperStatus, wall: number) {
    try {
      const series = (this.store.get('fleetSparkline') ?? {}) as Record<string, { t: number; v: number }[]>;
      for (const b of snapshot.analytics.bots as any[]) {
        if (typeof b.botId !== 'string' || !/^fleet-[a-z0-9-]{3,40}$/.test(b.botId) || !Number.isFinite(b.realized)) continue;
        const points = series[b.botId] ?? [];
        const last = points.at(-1);
        if (last && wall - last.t < 60000) continue;
        points.push({ t: wall, v: Number(b.realized.toFixed(2)) });
        while (points.length > 288) points.shift();
        series[b.botId] = points;
      }
      this.store.set('fleetSparkline', series);
    } catch { /* sparklines must never break the fleet tick */ }
  }

  /** Total-equity loss brake: a UTC-day reference equity is captured at the first tick
   *  of each day; when the day's equity drawdown (marked open P&L included) reaches
   *  equityLossBrakePct percent (or equity becomes unusable), NEW entries are latched
   *  off for that UTC day while the brake is enabled. Explicitly disabling bypasses
   *  the latch; re-enabling the same day restores it. References and latches persist
   *  across restarts. No bot or session authorization is changed by the brake. */
  checkEquityBrake(snapshot: PaperStatus, wall: number): { tripped: boolean; detail: string } {
    const pct = Number(this.store.get('equityLossBrakePct'));
    if (!Number.isFinite(pct) || pct <= 0) return { tripped: false, detail: 'brake disabled' };
    const day = new Date(wall).toISOString().slice(0, 10);
    const key = `equityDayRef:${day}`;
    // Store.get returns NULL for a missing key; Number(null) is 0, which would poison
    // the drawdown math — the missing-reference case must be handled explicitly.
    const storedRef = this.store.get(key);
    let ref = storedRef == null ? Number.NaN : Number(storedRef);
    const equity = Number(snapshot.analytics.equity);
    const usableEquity = snapshot.analytics.equity != null && Number.isFinite(equity) && equity > 0;
    if (!Number.isFinite(ref) && usableEquity) { this.store.set(key, equity); ref = equity; }
    const dropPct = ref > 0 ? (ref - equity) / ref * 100 : 0;
    const latchKey = `equityBrakeTripped:${day}`;
    const tripped = !!this.store.get(latchKey) || !usableEquity || dropPct >= pct;
    if (tripped) this.store.set(latchKey, true);
    const detail = !usableEquity ? 'no usable equity; new entries blocked' :
      `day reference ${ref.toFixed(2)}, equity ${equity.toFixed(2)}, drawdown ${dropPct.toFixed(2)}% (limit ${pct}%)${this.store.get(latchKey) ? '; UTC-day brake latched' : ''}`;
    if (tripped && !this.store.get(`equityBrakeAudit:${day}`)) {
      this.store.set(`equityBrakeAudit:${day}`, true);
      this.store.audit('FLEET_EQUITY_BRAKE', detail);
      this.journal.record({ time: new Date(wall).toISOString(), botId: 'fleet-system', strategyId: 'system', symbol: 'all',
        decision: 'guard-pause', rationale: `total-equity loss brake tripped: ${detail} (new entries blocked; protection unaffected)` });
    }
    return { tripped, detail };
  }

  /** Operator control: 0 disables, otherwise 0.1..50 percent of UTC-day reference equity. */
  setEquityBrake(pct: unknown) {
    const value = Number(pct);
    if (!Number.isFinite(value) || (value !== 0 && (value < 0.1 || value > 50))) throw new Error('pct must be 0 (disable) or 0.1..50');
    this.store.set('equityLossBrakePct', value === 0 ? null : value);
    this.store.audit('FLEET_EQUITY_BRAKE_SET', `equity loss brake ${value === 0 ? 'disabled' : `${value}% of UTC-day reference equity`}`);
    return { pct: this.store.get('equityLossBrakePct') ?? 0 };
  }

  // ---- Operator commands -------------------------------------------------------

  private requireIdleSubmit() { if (this.submitBusy) throw new Error('A bot order is in flight; retry in a moment'); }

  create(body: any) {
    this.requireIdleSubmit();
    const slug = typeof body?.slug === 'string' && SLUG.test(body.slug) ? body.slug : null;
    if (!slug) throw new Error('Bot slug required: 2–31 chars, lowercase letters, digits, dashes');
    const id = `fleet-${slug}`;
    if (this.bot(id)) throw new Error(`Bot ${id} already exists`);
    const strategy = this.registry.get(body.strategyId ?? '');
    if (strategy.researchOnly) throw new Error('Research-only strategy: replay evaluation only, not fleet automation');
    const params = validateParams(strategy, body.params ?? {});
    if (this.promotion && !this.promotion.allows(strategy, params)) throw new Error(`Strategy config not promoted by the research gate (${this.promotion.mode}); run scripts/research-promote.ts first`);
    const symbol = body.symbol;
    if (typeof symbol !== 'string' || !SYMBOL.test(symbol)) throw new Error('Invalid market symbol');
    const risk = this.store.get('risk') ?? { maxOrderNotional: 40000 };
    const bot: FleetBot = {
      id, name: typeof body.name === 'string' && body.name.trim() && body.name.length <= 60 ? body.name.trim() : strategy.name,
      strategyId: strategy.id, params, symbol, leverage: money(body.leverage ?? 1, 'leverage', 1, 20),
      maxNotionalPerOrder: money(body.maxNotionalPerOrder ?? 1000, 'maxNotionalPerOrder', 10, risk.maxOrderNotional),
      maxOpenNotional: money(body.maxOpenNotional ?? 2000, 'maxOpenNotional', 10, 1e8),
      maxOrdersPerHour: money(body.maxOrdersPerHour ?? 30, 'maxOrdersPerHour', 1, 120),
      cooldownMs: money(body.cooldownMs ?? 5000, 'cooldownMs', 1000, 3600000),
      maxDailyLossUsd: money(body.maxDailyLossUsd ?? 100, 'maxDailyLossUsd', 1, 1e6),
      status: 'paused', createdAt: new Date().toISOString(),
      stats: { orders: 0, fills: 0, rejected: 0, lastDecisionAt: null, lastError: null }
    };
    this.bots.push(bot); this.save();
    this.store.audit('FLEET_BOT_CREATE', `${id}: ${strategy.id} on ${symbol}; paper-only`);
    this.journal.record({ time: bot.createdAt, botId: id, strategyId: strategy.id, symbol, decision: 'bot-create', rationale: `${bot.name}; caps ${bot.maxNotionalPerOrder}/${bot.maxOpenNotional} USD, ${bot.maxOrdersPerHour}/h, loss stop ${bot.maxDailyLossUsd} USD` });
    this.hooks.onWatchChange?.();
    return this.status();
  }

  update(body: any) {
    this.requireIdleSubmit();
    const bot = this.bot(body?.id);
    if (!bot) throw new Error('Unknown bot');
    if (bot.status === 'running') throw new Error('Pause the bot before editing it');
    if (body.params !== undefined || (body.strategyId !== undefined && body.strategyId !== bot.strategyId)) {
      const strategy = this.registry.get(body.strategyId ?? bot.strategyId);
      if (strategy.researchOnly) throw new Error('Research-only strategy: replay evaluation only, not fleet automation');
      const nextParams = validateParams(strategy, body.params ?? bot.params);
      if (this.promotion && !this.promotion.allows(strategy, nextParams)) throw new Error(`Strategy config not promoted by the research gate (${this.promotion.mode}); run scripts/research-promote.ts first`);
      bot.strategyId = strategy.id;
      bot.params = nextParams;
      this.windows.delete(bot.id);
    }
    if (body.symbol !== undefined) {
      if (typeof body.symbol !== 'string' || !SYMBOL.test(body.symbol)) throw new Error('Invalid market symbol');
      if (body.symbol !== bot.symbol) { bot.symbol = body.symbol; this.windows.delete(bot.id); }
    }
    const risk = this.store.get('risk') ?? { maxOrderNotional: 40000 };
    if (body.leverage !== undefined) bot.leverage = money(body.leverage, 'leverage', 1, 20);
    if (body.maxNotionalPerOrder !== undefined) bot.maxNotionalPerOrder = money(body.maxNotionalPerOrder, 'maxNotionalPerOrder', 10, risk.maxOrderNotional);
    if (body.maxOpenNotional !== undefined) bot.maxOpenNotional = money(body.maxOpenNotional, 'maxOpenNotional', 10, 1e8);
    if (body.maxOrdersPerHour !== undefined) bot.maxOrdersPerHour = money(body.maxOrdersPerHour, 'maxOrdersPerHour', 1, 120);
    if (body.cooldownMs !== undefined) bot.cooldownMs = money(body.cooldownMs, 'cooldownMs', 1000, 3600000);
    if (body.maxDailyLossUsd !== undefined) bot.maxDailyLossUsd = money(body.maxDailyLossUsd, 'maxDailyLossUsd', 1, 1e6);
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 60) throw new Error('Invalid bot name');
      bot.name = body.name.trim();
    }
    this.save();
    this.store.audit('FLEET_BOT_UPDATE', bot.id);
    this.journal.record({ time: new Date().toISOString(), botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol, decision: 'bot-update', rationale: 'Bot configuration updated' });
    this.hooks.onWatchChange?.();
    return this.status();
  }

  delete(body: any) {
    this.requireIdleSubmit();
    const bot = this.bot(body?.id);
    if (!bot) throw new Error('Unknown bot');
    if (bot.status === 'running') throw new Error('Pause the bot before deleting it');
    const attributed = this.paper.status().analytics.bots.find(row => row.botId === bot.id);
    if (attributed?.openNotionalUsd) throw new Error('Bot still has open notional attributed; close its positions first');
    this.bots = this.bots.filter(b => b.id !== bot.id);
    this.windows.delete(bot.id); this.submitTimes.delete(bot.id); this.lastSubmitAt.delete(bot.id);
    this.lastSkipJournal.delete(bot.id); this.lastHoldJournal.delete(bot.id);
    this.save();
    this.store.audit('FLEET_BOT_DELETE', bot.id);
    this.journal.record({ time: new Date().toISOString(), botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol, decision: 'bot-delete', rationale: 'Bot removed' });
    this.hooks.onWatchChange?.();
    return this.status();
  }

  startBot(body: any) {
    this.requireIdleSubmit();
    const bot = this.bot(body?.id);
    if (!bot) throw new Error('Unknown bot');
    if (bot.status === 'running') return this.status();
    if (this.store.get('halted')) throw new Error('Emergency halt is latched. Reset explicitly before starting.');
    bot.status = 'running'; bot.stats.lastError = null;
    this.interruptHold(bot.id);
    this.save(); this.store.audit('FLEET_BOT_START', bot.id);
    this.journal.record({ time: new Date().toISOString(), botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol, decision: 'bot-start', rationale: 'Operator started the bot (paper only)' });
    this.hooks.onWatchChange?.();
    return this.status();
  }

  pauseBot(body: any) {
    this.requireIdleSubmit();
    const bot = this.bot(body?.id);
    if (!bot) throw new Error('Unknown bot');
    bot.status = 'paused';
    this.interruptHold(bot.id);
    this.save(); this.store.audit('FLEET_BOT_PAUSE', bot.id);
    this.journal.record({ time: new Date().toISOString(), botId: bot.id, strategyId: bot.strategyId, symbol: bot.symbol, decision: 'bot-pause', rationale: 'Operator paused the bot' });
    return this.status();
  }

  enable(body: any) {
    if (body?.confirm !== 'ENABLE PAPER AUTOMATION') throw new Error('Explicit "ENABLE PAPER AUTOMATION" confirmation required');
    if (this.store.get('halted')) throw new Error('Emergency halt is latched');
    setPaperAutomationEnabled(this.store, 'fleet', true);
    this.store.audit('FLEET_AUTOMATION_ON', 'Bounded paper automation authorized for this session only');
    this.journal.record({ time: new Date().toISOString(), botId: 'fleet-system', strategyId: 'system', symbol: 'all', decision: 'automation-enable', rationale: 'Operator authorized paper automation for this session' });
    return this.status();
  }

  disable() {
    setPaperAutomationEnabled(this.store, 'fleet', false);
    this.store.audit('FLEET_AUTOMATION_OFF', 'Fleet automation authorization withdrawn');
    this.journal.record({ time: new Date().toISOString(), botId: 'fleet-system', strategyId: 'system', symbol: 'all', decision: 'automation-disable', rationale: 'Operator withdrew paper automation' });
    return this.status();
  }

  status() {
    let snapshot: PaperStatus | null = null;
    try { snapshot = this.paper.status(); } catch { snapshot = null; }
    const attribution = new Map((snapshot?.analytics.bots ?? []).map(b => [b.botId, b]));
    return {
      enabled: !!this.store.get('fleetEnabled'),
      guard: this.guard.status(),
      // The forward verifier and scheduler are offline fixtures, never active Fleet sessions.
      btcDeployment: { state: 'parked' as const, asOf: new Date(this.clock.wall()).toISOString(), account: btcPaperAccountContext(snapshot) },
      strategies: this.registry.list(),
      promotion: this.promotion ? this.promotion.describe() : { mode: 'unverified', reasons: ['No research gate installed; strategy configs are not SPA-verified.'] },
      bots: this.bots.map(bot => {
        const a = attribution.get(bot.id);
        const dayKey = new Date().toISOString().slice(0, 10);
        const dayRealized = (snapshot?.analytics.trades ?? []).filter((t: any) => t.botId === bot.id && t.time.slice(0, 10) === dayKey).reduce((s: number, t: any) => s + t.pnl, 0);
        return { ...bot, windowSamples: this.windows.get(bot.id)?.length ?? 0, openNotionalUsd: snapshot ? a?.openNotionalUsd ?? 0 : null,
          attribution: a ? { realized: a.realized, fees: a.fees, trades: a.trades, winRate: a.winRate, fills: a.fills, volume: a.volume } : null,
          dayRealizedUsd: dayRealized };
      }),
      sparklines: (this.store.get('fleetSparkline') ?? {}) as Record<string, { t: number; v: number }[]>,
      journal: this.journal.list({ limit: 50 }),
      decisionEvidence: { failures: this.evidenceFailures, lastError: this.lastEvidenceError },
      equityBrake: (() => {
        const pct = Number(this.store.get('equityLossBrakePct')) || 0;
        const day = new Date(this.clock.wall()).toISOString().slice(0, 10);
        const ref = Number(this.store.get(`equityDayRef:${day}`)) || null;
        const equity = snapshot ? Number(snapshot.analytics.equity) : null;
        const dropPct = ref && equity !== null && ref > 0 ? Number(((ref - equity) / ref * 100).toFixed(3)) : null;
        const invalidEquity = equity === null || !Number.isFinite(equity) || equity <= 0;
        return { pct, ref, equity, dropPct, tripped: pct > 0 && (!!this.store.get(`equityBrakeTripped:${day}`) || invalidEquity || (dropPct !== null && dropPct >= pct)) };
      })(),
      limits: { note: 'Closer-of-closed-leg attribution; funding and open P&L are account-level. Automation authorization does not survive restart.', maxBots: 12 }
    };
  }
}
