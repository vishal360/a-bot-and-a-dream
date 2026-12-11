import type { Store } from './store';
import type { DecisionJournal } from './journal';
import { existsSync, readFileSync } from 'node:fs';
import { buildProposal, validateProposalFields, validateStoredProposal, type AgentProposal } from './agent-contract';
import { ensembleDirection } from './agent-ensemble';
import { AgentPromotion, loadGateStats, recordGateOutcome } from './agent-promotion';
import { AgentSpendBlocked, AgentUsageLedger } from './agent-usage';
import { setPaperAutomationEnabled } from './paper-automation-authorization';

export type AgentMarketContext = {
  symbol: string; mark: number; fundingRate: number | null; equity: number | null; time: string;
};
export type AgentContextProvider = () => AgentMarketContext[];
export type AgentPersona = { agentId: string; model: string; persona: string; fallbackModels?: string[] };

/** The locked agent roster: three independent proposal sources for the 2-of-3 ensemble.
 *  Deliberately cheap models on the free tier; the personas disagree by construction. */
export const DEFAULT_AGENTS: AgentPersona[] = [
  { agentId: 'agent-gemini-momentum', model: 'gemini-3.8-flash', fallbackModels: ['gemini-3.5-flash-lite'], persona: 'You are a short-horizon momentum analyst for crypto perpetuals. You favor continuation of the recent move when the data supports it.' },
  { agentId: 'agent-gemini-skeptic', model: 'gemini-3.5-flash-lite', fallbackModels: ['gemini-3.8-flash'], persona: 'You are a conservative risk analyst. You distrust continuation, look for exhaustion, and prefer flat unless the evidence is strong.' },
  { agentId: 'agent-gemini-flow', model: 'gemini-3.5-flash-lite', fallbackModels: ['gemini-3.8-flash'], persona: 'You are a market-microstructure analyst focused on funding, mark vs index relationships and short-term flow.' },
];
// Model roster current as of 2026-10-30: Google deprecated gemini-2.5-* for new keys
// (HTTP 404 "no longer available to new users"); 3.8-flash occasionally 503s under load
// (the runtime retries), 3.5-flash-lite serves reliably.

/** One open shadow opinion: the ENSEMBLE's formed direction, or an individual
 *  persona's raw vote. Both are graded at expiry against the real mark — the
 *  ensemble to judge the quorum mechanism, the personas to judge each analyst. */
export type PendingShadow = {
  id: string; agentId: string; symbol: string; direction: 'long' | 'short'; confidence: number;
  markAt: number; markObservedAt?: string; rationale: string; createdAt: string; expiresAtMs: number;
};

class RuntimeInterrupted extends Error {}
class RequestCapReached extends Error {}
class RequestAccountingBlocked extends Error {}
const REQUEST_ACCOUNTING_VERSION = 1;
const OUTCOME_INTERVAL_MS = 15000;
const GRADING_TOLERANCE_MS = 60000;

export type AgentRuntimeOptions = {
  agents?: AgentPersona[];
  intervalMs?: number;
  dailyRequestCap?: number;
  requestTimeoutMs?: number;
  spendPolicy?: string;
  maxMarketsPerTick?: number;
  now?: () => number;
  /** Paper executor for a PROMOTED ensemble (src/agent-promotion.ts). Undefined =
   *  no execution path exists at all: the gate can unlock but nothing ever fires. */
  execute?: (order: { id: string; symbol: string; side: 'buy' | 'sell'; quantity: number; agentId: string; reason: string }) => Promise<unknown>;
  /** Conformal calibration artifact (research/conformal_calibration.py) surfaced on /activity. */
  calibrationPath?: string;
};

/** The agent runtime (docs/AGENT_SETUP.md, build order steps 2-3): calls the configured
 *  Gemini models for proposals, builds expiring contracts, applies the 2-of-3 ensemble,
 *  journals everything (journal-as-agent-memory) and runs SHADOW MODE: proposals are
 *  recorded and graded at expiry against the real mark, but NOTHING is ever executed.
 *
 *  Accountability is per persona: EVERY valid persona proposal is tracked to expiry and
 *  graded individually (botId = the persona's agentId), alongside the ensemble grade —
 *  so the dashboard can show which analysts deserve trust and which do not.
 *
 *  Fail-closed properties: the runtime proposes only while the session-only
 *  `agentEnabled` latch is on (cleared on restart, audited); a missing or exhausted
 *  GEMINI_API_KEY degrades to no agents; a hard daily request cap stops all model calls;
 *  malformed model output is journaled as a rejection, never guessed into a proposal. */
export class AgentRuntime {
  private timer: ReturnType<typeof setInterval> | null = null;
  private outcomeTimer: ReturnType<typeof setInterval> | null = null;
  private generation = 0;
  private stopped = false;
  private inFlight: AbortController | null = null;
  private failures: string[] = [];
  private busy = false;
  private lastTickAt: string | null = null;
  private readonly promotion: AgentPromotion;
  private readonly usage: AgentUsageLedger;
  private personaStreaks: Record<string, number> = {};

  constructor(
    private store: Store,
    private journal: DecisionJournal,
    private context: AgentContextProvider,
    private geminiFetch: typeof fetch,
    private options: AgentRuntimeOptions = {},
  ) {
    if (!Number.isInteger(this.cap) || this.cap < 3) throw new Error('Invalid daily request cap');
    if (!Number.isInteger(this.intervalMs) || this.intervalMs < 30000) throw new Error('Agent tick interval must be >= 30000ms');
    this.usage = new AgentUsageLedger(this.store.db, this.options.spendPolicy ?? process.env.ALGORY_AGENT_SPEND_POLICY);
    // Restart discipline (docs/AGENT_SETUP.md): a session-only shadow latch never survives a
    // restart; a PERSISTED one does (the operator opted in at enable time). Agent EXECUTION
    // is always session-only: a restart re-locks the promotion gate, no exceptions.
    if (this.store.get('agentEnabled') && this.store.get('agentShadowPersist') !== true) {
      setPaperAutomationEnabled(this.store, 'agent', false);
      this.store.audit('AGENT_AUTOMATION_OFF', 'Restart cleared the session-only agent shadow authorization');
    }
    if (this.store.get('agentExecEnabled')) {
      this.store.set('agentExecEnabled', false);
      this.store.audit('AGENT_EXECUTION_OFF', 'Restart locked agent paper execution; the promotion gate must be re-unlocked');
    }
    this.promotion = new AgentPromotion(this.store, this.journal);
    this.personaStreaks = (this.store.get('agentPersonaStreaks') ?? {}) as Record<string, number>;
  }

  private get agents(): AgentPersona[] { return this.options.agents ?? DEFAULT_AGENTS; }
  private get intervalMs(): number { return this.options.intervalMs ?? 600000; }
  private get cap(): number { return this.options.dailyRequestCap ?? 500; }
  private nowMs(): number { return this.options.now?.() ?? Date.now(); }

  start() {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, this.intervalMs);
    // Outcome collection must not wait for the slow model cadence (or an in-flight HTTP call).
    this.outcomeTimer = setInterval(() => { try { this.gradeOutcomes(); } catch (error) { this.fail(`Outcome grading failed: ${(error as Error).message}`); } }, OUTCOME_INTERVAL_MS);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.outcomeTimer) clearInterval(this.outcomeTimer);
    this.timer = this.outcomeTimer = null;
    this.stopped = true;
    this.interrupt();
  }

  private interrupt() { this.generation++; this.inFlight?.abort(); }
  private assertActive(generation: number) {
    if (this.stopped || generation !== this.generation || !this.store.get('agentEnabled')) throw new RuntimeInterrupted('agent cycle interrupted');
  }

  /** Independent, synchronous collection: continues while shadow proposal generation is disabled. */
  gradeOutcomes(): number { return this.stopped ? 0 : this.expireShadows(); }

  private apiKey(): string | null {
    const key = process.env.GEMINI_API_KEY;
    return typeof key === 'string' && key.trim().length >= 20 ? key.trim() : null;
  }

  private dayKey(): string { return new Date(this.nowMs()).toISOString().slice(0, 10); }
  private requestsUsed(): number { return this.store.get(`agentRequests:${this.dayKey()}`) ?? 0; }
  private requestAccountingError(day: string): string | null {
    const used = this.store.get(`agentRequests:${day}`) ?? 0;
    const version = this.store.get(`agentRequestAccountingVersion:${day}`);
    if (!Number.isSafeInteger(used) || used < 0) return 'Invalid persisted request count';
    if (version !== null && version !== REQUEST_ACCOUNTING_VERSION) return 'Unknown request accounting schema; model requests blocked';
    if (used > 0 && version !== REQUEST_ACCOUNTING_VERSION) return 'Legacy request count is not an outbound-attempt ledger; model requests blocked until next UTC day';
    return null;
  }

  enable(body: any) {
    if (!body || body.confirm !== 'ENABLE AGENT SHADOW') throw new Error('Type ENABLE AGENT SHADOW to confirm: agents propose in shadow mode only (no orders)');
    const persist = body.persist === true;
    setPaperAutomationEnabled(this.store, 'agent', true);
    this.store.set('agentShadowPersist', persist);
    this.store.audit('AGENT_SHADOW_ON', persist
      ? 'Operator enabled agent shadow mode; PERSIST across restarts (journal-only, no orders)'
      : 'Operator enabled agent shadow mode for this session; no orders, journal-only');
    return this.status();
  }

  disable() {
    setPaperAutomationEnabled(this.store, 'agent', false);
    this.interrupt();
    this.store.audit('AGENT_SHADOW_OFF', 'Operator disabled agent shadow mode');
    return this.status();
  }

  /** Shadow-to-paper promotion gate (src/agent-promotion.ts): unlock requires the exact
   *  phrase AND an eligible graded record; lock() re-locks at any time; restarts re-lock. */
  unlock(body: any) {
    if (!this.options.execute) throw new Error('Agent execution unavailable: no executor is wired into this runtime');
    return this.promotion.unlock(body);
  }
  lock() { return this.promotion.lock(); }

  /** Dashboard feed (GET /api/agents/activity): runtime status + the agent-memory
   *  journal + the live marks needed to grade open opinions client-side. */
  activity(limit = 150) {
    let marks: Record<string, number> = {};
    try { marks = Object.fromEntries(this.context().map(m => [m.symbol, m.mark])); } catch { marks = {}; }
    return {
      status: this.status(),
      entries: this.journal.listByBotPrefix('agent-', limit),
      marks,
      calibration: this.readCalibration(),
      open: {
        ensemble: (this.store.get('agentShadowPending') ?? []) as PendingShadow[],
        personas: (this.store.get('agentPersonaPending') ?? []) as PendingShadow[],
      },
    };
  }

  status() {
    const pending = (this.store.get('agentShadowPending') ?? []) as PendingShadow[];
    const personas = (this.store.get('agentPersonaPending') ?? []) as PendingShadow[];
    const day = this.dayKey(), used = this.requestsUsed();
    return {
      enabled: !!this.store.get('agentEnabled'),
      shadowPersist: this.store.get('agentShadowPersist') === true,
      apiKeyPresent: !!this.apiKey(),
      models: this.agents.map(a => ({ agentId: a.agentId, model: a.model })),
      requests: { day, used, cap: this.cap,
        accountingVersion: this.store.get(`agentRequestAccountingVersion:${day}`),
        accountingBlockedReason: this.requestAccountingError(day) },
      usage: this.usage.status(day, used),
      pendingShadow: pending.length,
      pendingShadowList: pending,
      personaPending: personas.length,
      personaPendingList: personas,
      labelPolicy: 'Approximate sampled labels: post-response anchors may precede proposal issue by up to 60s; not exact prospective returns',
      intervalMs: this.intervalMs,
      lastTickAt: this.lastTickAt,
      failures: this.failures.slice(-5),
      execution: { ...this.promotion.status(), executorWired: !!this.options.execute },
      darkPersonas: Object.fromEntries(Object.entries(this.personaStreaks).filter(([, n]) => n >= 5)),
    };
  }

  /** One runtime cycle: expire old shadows, then (when enabled) ask every agent for every
   *  watched market, ensemble the valid proposals, journal, and open new shadows. */
  async tick(): Promise<{ ran: boolean; reason?: string; proposals?: number; rejections?: number; shadowsOpened?: number; shadowsClosed?: number }> {
    if (this.stopped) return { ran: false, reason: 'agent runtime is stopped' };
    if (this.busy) return { ran: false, reason: 'tick already in flight' };
    this.busy = true;
    const generation = this.generation;
    try {
      const shadowsClosed = this.gradeOutcomes();
      if (!this.store.get('agentEnabled')) return { ran: false, reason: 'agent shadow mode is disabled', shadowsClosed };
      const key = this.apiKey();
      if (!key) { this.fail('GEMINI_API_KEY missing; agents idle'); return { ran: false, reason: 'GEMINI_API_KEY missing', shadowsClosed }; }
      const accountingError = this.requestAccountingError(this.dayKey());
      if (accountingError) return { ran: false, reason: accountingError, shadowsClosed };
      const used = this.requestsUsed();
      const usageBlock = this.usage.status(this.dayKey(), used).blockedReason;
      if (usageBlock) return { ran: false, reason: usageBlock, shadowsClosed };
      if (used >= this.cap) {
        this.journalCap(used);
        return { ran: false, reason: `daily request cap reached (${used}/${this.cap})`, shadowsClosed };
      }
      const markets = this.context().filter(m => this.freshMarket(m, this.nowMs())).slice(0, this.options.maxMarketsPerTick ?? 2);
      let proposals = 0, rejections = 0, shadowsOpened = 0;
      for (const market of markets) {
        const valid: AgentProposal[] = [];
        for (const agent of this.agents) {
          try {
            this.assertActive(generation);
            const { text, model: usedModel } = await this.askModel(agent, market, key, generation);
            this.assertActive(generation);
            if (!this.freshMarket(market, this.nowMs())) throw new Error('market context became stale during model request');
            const fields = extractProposalJson(text);
            const issuedAt = this.nowMs();
            const anchor = this.prospectiveAnchor(market.symbol, issuedAt);
            if (!anchor) throw new Error('no fresh post-response market observation for prospective outcome anchor');
            const proposal = buildProposal(fields, { id: crypto.randomUUID(), agentId: agent.agentId, symbol: market.symbol }, issuedAt);
            this.journal.record({
              time: new Date(this.nowMs()).toISOString(), botId: agent.agentId, strategyId: 'agent-llm', symbol: market.symbol,
              decision: 'agent-proposal', rationale: `${proposal.direction} @ conf ${proposal.confidence.toFixed(2)}; horizon ${proposal.horizonSeconds}s; ${proposal.rationale}`.slice(0, 500),
              inputs: { direction: proposal.direction, confidence: proposal.confidence, horizonSeconds: proposal.horizonSeconds, expiresAt: proposal.expiresAt,
                mark: anchor.mark, markObservedAt: anchor.time, proposalIssuedAt: proposal.createdAt,
                anchorUncertaintyMs: issuedAt - Date.parse(anchor.time), labelPolicy: 'approximate: fresh sampled anchor may precede issue by up to 60s',
                promptMark: market.mark, promptObservedAt: market.time, model: usedModel },
              riskChecks: [{ check: 'shadow-mode', pass: true, detail: 'no orders; journal-only' }],
            });
            this.trackPersona(proposal, anchor);
            if (this.personaStreaks[agent.agentId]) { this.personaStreaks[agent.agentId] = 0; this.store.set('agentPersonaStreaks', this.personaStreaks); }
            valid.push(proposal);
            proposals++;
          } catch (error) {
            if (error instanceof AgentSpendBlocked) return { ...this.finish(proposals, rejections, shadowsOpened, shadowsClosed), reason: error.message };
            if (error instanceof RuntimeInterrupted || error instanceof RequestAccountingBlocked) return this.finish(proposals, rejections, shadowsOpened, shadowsClosed);
            if (error instanceof RequestCapReached) {
              this.journalCap(this.requestsUsed());
              return this.finish(proposals, rejections, shadowsOpened, shadowsClosed);
            }
            rejections++;
            this.personaStreaks[agent.agentId] = (this.personaStreaks[agent.agentId] ?? 0) + 1;
            this.store.set('agentPersonaStreaks', this.personaStreaks);
            this.journal.record({
              time: new Date(this.nowMs()).toISOString(), botId: agent.agentId, strategyId: 'agent-llm', symbol: market.symbol,
              decision: 'agent-reject', rationale: `model proposal rejected: ${(error as Error).message}`.slice(0, 500),
              riskChecks: [{ check: 'shadow-mode', pass: true, detail: 'no orders; journal-only' }],
            });
          }
        }
        // Do not re-anchor older votes after a slow peer response. Both their contract
        // horizons and the shared price observation must still be live at quorum time.
        const formedAt = this.nowMs();
        const anchor = this.freshMarket(market, formedAt) ? this.prospectiveAnchor(market.symbol, formedAt) : null;
        const ensemble = anchor ? ensembleDirection(valid.filter(p => Date.parse(p.expiresAt) > formedAt)) : null;
        if (ensemble && anchor) {
          const id = crypto.randomUUID();
          const priorForSymbol = ((this.store.get('agentShadowPending') ?? []) as PendingShadow[]).filter(p => p.agentId === 'agent-ensemble' && p.symbol === market.symbol).length;
          this.journal.record({
            time: new Date(this.nowMs()).toISOString(), botId: 'agent-ensemble', strategyId: 'agent-llm', symbol: market.symbol,
            decision: 'agent-proposal',
            rationale: `ensemble ${ensemble.direction} @ conf ${ensemble.confidence.toFixed(2)} (${ensemble.agreeing.join(' + ')}; dissent: ${ensemble.dissenting.join(', ') || 'none'}); shadow only`.slice(0, 500),
            inputs: { direction: ensemble.direction, confidence: ensemble.confidence, mark: anchor.mark, markObservedAt: anchor.time,
              proposalIssuedAt: new Date(formedAt).toISOString(), anchorUncertaintyMs: formedAt - Date.parse(anchor.time),
              labelPolicy: 'approximate: fresh sampled anchor may precede issue by up to 60s',
              promptMark: market.mark, promptObservedAt: market.time, agreeing: ensemble.agreeing.join(', '), dissenting: ensemble.dissenting.join(', ') },
            riskChecks: [
              { check: 'shadow-mode', pass: true, detail: 'no orders; journal-only' },
              { check: 'ensemble-quorum', pass: true, detail: `${ensemble.agreeing.length}-of-${this.agents.length}` },
            ],
          });
          this.openShadow({ id, agentId: 'agent-ensemble', symbol: market.symbol, direction: ensemble.direction,
            confidence: ensemble.confidence, markAt: anchor.mark, markObservedAt: anchor.time,
            rationale: `${ensemble.direction} by ${ensemble.agreeing.join(' + ')}`,
            createdAt: new Date(this.nowMs()).toISOString(), expiresAtMs: this.nowMs() + 900 * 1000 });
          void this.maybeExecute(ensemble, anchor, priorForSymbol, valid.filter(p => ensemble.agreeing.includes(p.agentId)));
          shadowsOpened++;
        } else {
          this.journal.record({
            time: new Date(this.nowMs()).toISOString(), botId: 'agent-ensemble', strategyId: 'agent-llm', symbol: market.symbol,
            decision: 'skip', rationale: !this.freshMarket(market, this.nowMs())
              ? 'ensemble rejected: market observation became stale before quorum formation'
              : 'ensemble: no 2-of-3 agreement among unexpired proposals',
            riskChecks: [{ check: 'shadow-mode', pass: true, detail: 'no orders; journal-only' }],
          });
        }
      }
      return this.finish(proposals, rejections, shadowsOpened, shadowsClosed);
    } finally { this.busy = false; }
  }

  private finish(proposals: number, rejections: number, shadowsOpened: number, shadowsClosed: number) {
    this.lastTickAt = new Date(this.nowMs()).toISOString();
    return { ran: true, proposals, rejections, shadowsOpened, shadowsClosed };
  }

  private journalCap(used: number) {
    const flag = `agentCapJournaled:${this.dayKey()}`;
    if (this.store.get(flag)) return;
    this.store.set(flag, true);
    this.journal.record({
      time: new Date(this.nowMs()).toISOString(), botId: 'agent-ensemble', strategyId: 'agent-llm', symbol: 'all',
      decision: 'skip', rationale: `daily model request cap reached (${used}/${this.cap}); agents idle until tomorrow`,
      riskChecks: [{ check: 'daily-request-cap', pass: false, detail: `${used}/${this.cap}` }],
    });
  }

  private fail(message: string) {
    this.failures.push(message);
    while (this.failures.length > 10) this.failures.shift();
    this.store.audit('AGENT_RUNTIME_FAILURE', message);
  }

  private censorOverflow(shadow: PendingShadow) {
    this.journal.record({ time: new Date(this.nowMs()).toISOString(), botId: shadow.agentId,
      strategyId: 'agent-llm', symbol: shadow.symbol, decision: 'agent-reject',
      rationale: 'Shadow outcome censored: pending capacity exceeded; excluded from accuracy and gate statistics',
      inputs: { grade: 'censored', censorReason: 'pending-capacity', proposalId: shadow.id,
        proposalIssuedAt: shadow.createdAt, targetExpiry: new Date(shadow.expiresAtMs).toISOString() } });
  }

  private openShadow(shadow: PendingShadow) {
    const pending = (this.store.get('agentShadowPending') ?? []) as PendingShadow[];
    pending.push(shadow);
    while (pending.length > 200) this.censorOverflow(pending.shift()!);
    this.store.set('agentShadowPending', pending);
  }

  /** Every valid persona proposal is tracked to expiry for per-analyst accountability. */
  private trackPersona(proposal: AgentProposal, anchor: AgentMarketContext) {
    if (proposal.direction === 'flat') return; // flat votes carry no gradeable direction
    const pending = (this.store.get('agentPersonaPending') ?? []) as PendingShadow[];
    pending.push({ id: proposal.id, agentId: proposal.agentId, symbol: proposal.symbol,
      direction: proposal.direction, confidence: proposal.confidence, markAt: anchor.mark, markObservedAt: anchor.time,
      rationale: proposal.rationale, createdAt: proposal.createdAt,
      expiresAtMs: this.nowMs() + proposal.horizonSeconds * 1000 });
    while (pending.length > 300) this.censorOverflow(pending.shift()!);
    this.store.set('agentPersonaPending', pending);
  }

  /** Re-read after inference; never reuse the prompt price as the outcome entry price.
   *  Feed observations are sampled, not synchronous: expose the bounded issue/sample uncertainty. */
  private prospectiveAnchor(symbol: string, issuedAt: number): AgentMarketContext | null {
    return this.context().find(m => m.symbol === symbol && this.freshMarket(m, issuedAt)) ?? null;
  }

  private freshMarket(market: AgentMarketContext, nowMs: number): boolean {
    const sampledAt = Date.parse(market.time);
    return Number.isFinite(market.mark) && market.mark > 0 && Number.isFinite(sampledAt)
      && sampledAt <= nowMs && nowMs - sampledAt <= GRADING_TOLERANCE_MS;
  }

  /** Grade every expired shadow — ensemble AND per-persona — against the fresh mark.
   *  Missing/stale/pre-expiry observations retry only within the fixed endpoint tolerance. */
  private expireShadows(): number {
    const nowMs = this.nowMs();
    let observations: AgentMarketContext[] = [];
    try { observations = this.context(); } catch { /* still censor overdue endpoints when the feed fails */ }
    const marks = new Map(observations.filter(m => this.freshMarket(m, nowMs)).map(m => [m.symbol, m]));
    // Grading, gate counters and pending removal must commit together: a crash must
    // not count the same prediction twice on restart.
    return this.store.db.transaction(() => {
      let closed = 0;
      closed += this.expireList('agentShadowPending', 'agent-ensemble', marks, nowMs);
      closed += this.expireList('agentPersonaPending', undefined, marks, nowMs);
      return closed;
    }).immediate();
  }

  /** Grade one pending list. `fixedBotId` set = ensemble list (all outcomes under
   *  agent-ensemble); undefined = per-persona list (each outcome under its own agentId). */
  private expireList(storeKey: string, fixedBotId: string | undefined, marks: Map<string, AgentMarketContext>, nowMs: number): number {
    const pending = (this.store.get(storeKey) ?? []) as PendingShadow[];
    if (!pending.length) return 0;
    const remaining = pending.filter(p => {
      if (p.expiresAtMs > nowMs) return true;
      const botId = fixedBotId ?? p.agentId;
      const lagMs = nowMs - p.expiresAtMs;
      // Fixed 60s grading tolerance. Beyond it, censor rather than silently change
      // a prediction's horizon. This is a label policy, never a position exit.
      if (lagMs > GRADING_TOLERANCE_MS) {
        this.journal.record({ time: new Date(nowMs).toISOString(), botId, strategyId: 'agent-llm', symbol: p.symbol,
          decision: 'agent-reject', rationale: 'Shadow outcome censored: expiry endpoint exceeded 60s grading tolerance; excluded from accuracy and gate statistics',
          inputs: { targetExpiry: new Date(p.expiresAtMs).toISOString(), actualLabelTime: new Date(nowMs).toISOString(), labelLagMs: lagMs, grade: 'censored' } });
        return false;
      }
      const observation = marks.get(p.symbol);
      if (!observation || Date.parse(observation.time) < p.expiresAtMs) return true;
      const markNow = observation.mark;
      const signed = p.direction === 'long' ? 1 : -1;
      const movePct = signed * (markNow - p.markAt) / p.markAt * 100;
      // Migrate/seed prior evidence before adding this outcome, otherwise an initial
      // direct grade could eclipse historical evidence or seed itself twice.
      if (fixedBotId === 'agent-ensemble') {
        const prior = loadGateStats(this.store, this.journal);
        if (prior.integrityError) throw new Error(prior.integrityError);
      }
      this.journal.record({
        time: new Date(nowMs).toISOString(), botId, strategyId: 'agent-llm', symbol: p.symbol,
        decision: 'agent-outcome',
        rationale: `${p.direction} ${p.symbol}: mark ${p.markAt.toFixed(2)} -> ${markNow.toFixed(2)} (${movePct >= 0 ? '+' : ''}${movePct.toFixed(3)}%) => ${movePct > 0 ? 'direction correct' : movePct < 0 ? 'direction wrong' : 'flat'} (shadow, no orders)`.slice(0, 500),
        inputs: { markAt: p.markAt, markAtExpiry: markNow, direction: p.direction, confidence: p.confidence, agents: p.agentId, grade: movePct > 0 ? 'correct' : movePct < 0 ? 'wrong' : 'flat', targetExpiry: new Date(p.expiresAtMs).toISOString(), actualLabelTime: new Date(nowMs).toISOString(), labelLagMs: lagMs, markObservedAt: observation.time },
        riskChecks: [{ check: 'shadow-mode', pass: true, detail: 'no orders; journal-only' }],
      });
      if (fixedBotId === 'agent-ensemble') {
        // Cumulative gate memory: the journal is a bounded ring, so the promotion gate
        // must NOT depend on it for history. One store row per UTC day survives forever.
        recordGateOutcome(this.store, new Date(nowMs).toISOString().slice(0, 10), movePct > 0, movePct);
      }
      return false;
    });
    this.store.set(storeKey, remaining);
    return pending.length - remaining.length;
  }

  /** Commit each outbound attempt before dispatch, including retries and fallback models.
   *  No await between the UTC-day snapshot, durable reservation and fetch dispatch. */
  private reserveRequest(model: string, role: string) {
    const at = new Date(this.nowMs()).toISOString(), day = at.slice(0, 10);
    return this.store.db.transaction(() => {
      const key = `agentRequests:${day}`;
      const error = this.requestAccountingError(day);
      if (error) throw new RequestAccountingBlocked(error);
      const used = this.store.get(key) ?? 0;
      if (used >= this.cap) throw new RequestCapReached('daily request cap reached');
      const reservation = this.usage.reserve(day, at, model, role, used);
      // Version is day-scoped: legacy counts are preserved, never reinterpreted as exact attempts.
      this.store.set(`agentRequestAccountingVersion:${day}`, REQUEST_ACCOUNTING_VERSION);
      this.store.set(key, used + 1);
      return reservation;
    }).immediate();
  }

  /** Ask one persona for a proposal, walking its model chain when a model is
   *  unavailable (404) or overloaded (429/503). Returns the response text AND the
   *  model that actually served it — the journal records the truth, not the plan. */
  private async askModel(agent: AgentPersona, market: AgentMarketContext, key: string, generation: number): Promise<{ text: string; model: string }> {
    const context = { symbol: market.symbol, mark: market.mark, fundingRate: market.fundingRate, accountEquity: market.equity, time: market.time };
    const prompt = `${agent.persona}${this.memoryBlock(agent.agentId)}\n\nCurrent market context (JSON):\n${JSON.stringify(context)}\n\n` +
      'Respond with ONLY a JSON object, no markdown fences, exactly this shape:\n' +
      '{"direction":"long"|"short"|"flat","confidence":0.0,"horizonSeconds":900,"rationale":"max 300 chars"}\n' +
      'direction is your opinion for the NEXT horizonSeconds (300..3600). confidence 0..1. You may answer flat.';
    const models = [agent.model, ...(agent.fallbackModels ?? [])];
    let lastError: Error = new Error('no model configured');
    for (const model of models) {
      for (let attempt = 1; ; attempt++) {
        this.assertActive(generation);
        if (!this.freshMarket(market, this.nowMs())) throw new Error('market context became stale before model dispatch');
        // Reservation failures must escape the fallback loop: no dispatch on storage failure.
        const reservation = this.reserveRequest(model, agent.agentId);
        const controller = new AbortController();
        this.inFlight = controller;
        let outcome: Parameters<AgentUsageLedger['finish']>[1] = 'transport-error';
        let metadata: unknown;
        try {
          const response = await this.geminiFetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.7, maxOutputTokens: 512 } }),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(this.options.requestTimeoutMs ?? 30000)]),
          });
          outcome = response.ok ? 'response' : 'http-error';
          if (response.ok) {
            const body = await response.json() as any;
            metadata = body?.usageMetadata;
            const text = body?.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join('') ?? '';
            return { text: String(text), model };
          }
          if ((response.status === 429 || response.status === 503) && attempt < 3) { await new Promise(r => setTimeout(r, 2000 * attempt)); continue; }
          lastError = new Error(`model ${model} HTTP ${response.status}`);
          break; // this model is unavailable: fall through to the next in the chain
        } catch (error) {
          this.assertActive(generation);
          lastError = error as Error;
          break; // network/timeout can try the next configured fallback
        } finally {
          if (this.inFlight === controller) this.inFlight = null;
          try { this.usage.finish(reservation, outcome, metadata); }
          catch {
            this.fail('Model response accounting could not be finalized; reservation retained');
            throw new RequestAccountingBlocked('Model response accounting could not be finalized');
          }
        }
      }
    }
    throw lastError;
  }

  /** Promoted-ensemble execution: at most ONE paper order per quorum per symbol while
   *  no ensemble opinion is already open for that symbol. Sized from account equity and
   *  the audited agentAllocationPct envelope — the paper executor re-enforces the
   *  envelope itself (fail-closed at 0), so this sizing can only ever be MORE
   *  conservative than policy. Every attempt journals. */
  private async maybeExecute(
    ensemble: { direction: 'long' | 'short'; confidence: number; agreeing: string[] },
    market: AgentMarketContext,
    priorForSymbol: number,
    proposals: AgentProposal[],
  ) {
    if (!this.freshMarket(market, this.nowMs()) || proposals.some(p => Date.parse(p.expiresAt) <= this.nowMs())) return;
    if (this.stopped || !this.store.get('agentEnabled') || !this.store.get('agentExecEnabled')) return;
    if (priorForSymbol > 0) return; // one open opinion per symbol: no pyramiding
    const execute = this.options.execute;
    if (!execute) { this.journalExecution('agent-reject', market, 'execution unavailable: no executor is wired into this runtime'); return; }
    const equity = market.equity ?? 0;
    if (!Number.isFinite(equity) || equity <= 0) { this.journalExecution('agent-reject', market, 'no account equity available for sizing'); return; }
    const pct = this.store.get('agentAllocationPct');
    if (!Number.isInteger(pct) || (pct as number) < 1) { this.journalExecution('agent-reject', market, 'agent allocation envelope is not set'); return; }
    const notionalUsd = equity * (pct as number) / 100;
    const quantity = Number((notionalUsd / market.mark).toFixed(4));
    if (!(quantity > 0)) { this.journalExecution('agent-reject', market, 'sizing rounded to zero'); return; }
    const side = ensemble.direction === 'long' ? 'buy' : 'sell';
    const reason = `ensemble ${ensemble.direction} @ conf ${ensemble.confidence.toFixed(2)} (${ensemble.agreeing.join(' + ')})`;
    if (!this.freshMarket(market, this.nowMs()) || proposals.some(p => Date.parse(p.expiresAt) <= this.nowMs())) return;
    try {
      await execute({ id: `agent-${crypto.randomUUID()}`, symbol: market.symbol, side, quantity, agentId: 'agent-ensemble', reason });
      this.journalExecution('agent-order', market, `paper ${side} ${quantity} ${market.symbol} (envelope ${pct}%): ${reason}`.slice(0, 500), { side, quantity, price: market.mark });
    } catch (error) {
      this.journalExecution('agent-reject', market, `paper order rejected: ${(error as Error).message}`.slice(0, 480));
    }
  }

  private journalExecution(kind: 'agent-order' | 'agent-reject', market: AgentMarketContext, rationale: string, numbers?: { side: 'buy' | 'sell'; quantity: number; price: number }) {
    try {
      this.journal.record({
        time: new Date(this.nowMs()).toISOString(), botId: 'agent-ensemble', strategyId: 'agent-llm', symbol: market.symbol,
        decision: kind, side: numbers?.side ?? null, quantity: numbers?.quantity ?? null, price: numbers?.price ?? null,
        rationale, riskChecks: [{ check: 'promotion-gate', pass: kind === 'agent-order', detail: 'agentExecEnabled session latch' }],
      });
    } catch { /* journaling must never crash the tick */ }
  }

  /** Journal-as-agent-memory (docs/AGENT_SETUP.md): the persona's own last graded shadow
   *  outcomes, oldest first, so each analyst can learn from its scored record. Bounded
   *  to 10 outcomes; no history means an empty block — memory is never invented. */
  private memoryBlock(agentId: string): string {
    try {
      const outcomes = this.journal.list({ botId: agentId, limit: 60 })
        .filter(e => e.decision === 'agent-outcome' && e.inputs && typeof (e.inputs as any).grade === 'string')
        .slice(0, 10);
      if (!outcomes.length) return '';
      const lines = outcomes.reverse().map(e => {
        const i = e.inputs as { direction?: string; grade?: string; markAt?: number; markAtExpiry?: number };
        const move = typeof i.markAt === 'number' && typeof i.markAtExpiry === 'number' && i.markAt > 0
          ? ((i.direction === 'long' ? 1 : -1) * (i.markAtExpiry - i.markAt) / i.markAt * 100)
          : null;
        const verdict = i.grade === 'correct' ? 'CORRECT' : i.grade === 'wrong' ? 'WRONG' : 'FLAT';
        return `- ${(i.direction ?? '?').toUpperCase()} ${verdict}${move !== null ? ` (move ${move >= 0 ? '+' : ''}${move.toFixed(2)}%)` : ''}`;
      });
      return `\n\nYour recent graded outcomes (oldest first, graded against the real mark at expiry):\n${lines.join('\n')}\nRepeat what worked; do not repeat what failed.`;
    } catch { return ''; }
  }

  /** Conformal calibration widths per persona (research/conformal_calibration.py output).
   *  Missing or broken artifact = null: the UI shows nothing rather than guessing. */
  private readCalibration(): Record<string, unknown> | null {
    const path = this.options.calibrationPath ?? 'research/calibration.json';
    try {
      if (!existsSync(path)) return null;
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch { return null; }
  }
}

/** Extract + validate the model-supplied proposal fields from raw model text.
 *  Strips markdown fences if present; anything malformed throws (journaled upstream). */
export function extractProposalJson(text: string): { direction: 'long' | 'short' | 'flat'; confidence: number; horizonSeconds: number; rationale: string } {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '');
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON object in model response');
  const raw = JSON.parse(cleaned.slice(start, end + 1));
  return validateProposalFields(raw);
}

/** Re-export for tests/operator tooling: stale stored shadows are re-validated on load. */
export { validateStoredProposal };
