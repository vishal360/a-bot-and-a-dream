import { test, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { Store } from '../src/store';
import { DecisionJournal } from '../src/journal';
import { AgentRuntime, type AgentMarketContext } from '../src/agent-runtime';

let savedKey: string | undefined;
beforeEach(() => { savedKey = process.env.GEMINI_API_KEY; process.env.GEMINI_API_KEY = 'test-only-fake-gemini-key'; });
afterEach(() => { if (savedKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = savedKey; });
const response = () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ direction: 'long', confidence: .8, horizonSeconds: 900, rationale: 'test' }) }] } }] });
const agents = [{ agentId: 'agent-test-a', model: 'primary', fallbackModels: ['fallback'], persona: 'test' }];
function setup(fetcher: typeof fetch = (async () => response()) as unknown as typeof fetch, options = {}) {
  let clock = Date.parse('2026-11-01T00:00:00Z');
  const store = new Store(':memory:');
  const journal = new DecisionJournal(store);
  let observation: AgentMarketContext | null = null;
  const runtime = new AgentRuntime(store, journal, () => observation ? [observation] : [{ symbol: 'BTC', mark: 100, time: new Date(clock).toISOString(), fundingRate: null, equity: null }], fetcher, { now: () => clock, ...options });
  runtime.enable({ confirm: 'ENABLE AGENT SHADOW' });
  return { store, journal, runtime, advance: (ms: number) => { clock += ms; }, time: () => clock, observe: (o: AgentMarketContext) => { observation = o; }, close: () => { runtime.stop(); store.db.close(); } };
}

test('default 10-minute model cadence grades 15-minute expiries independently, even during HTTP and after disable', async () => {
  const callbacks = new Map<number, () => void>();
  const interval = spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms: number) => { callbacks.set(ms, fn); return ms; }) as any);
  const clear = spyOn(globalThis, 'clearInterval').mockImplementation(((id: number) => { callbacks.delete(id); }) as any);
  let release!: (r: Response) => void;
  let blocked = false, calls = 0;
  const h = setup((async () => { calls++; if (blocked) return await new Promise<Response>(r => { release = r; }); return response(); }) as unknown as typeof fetch);
  try {
    h.runtime.start(); h.runtime.start();
    expect([...callbacks.keys()].sort((a, b) => a - b)).toEqual([15000, 600000]);
    await h.runtime.tick();
    h.advance(600000); blocked = true;
    const inFlight = h.runtime.tick();
    h.advance(300000);
    callbacks.get(15000)!();
    expect(h.journal.list({ limit: 100 }).filter(e => e.decision === 'agent-outcome')).toHaveLength(4);
    expect(h.runtime.status().execution.stats.graded).toBe(1);
    h.runtime.disable(); release(response()); await inFlight;
    expect(calls).toBe(4);
    expect(h.runtime.status().personaPending).toBe(0);
    h.runtime.stop(); expect(callbacks.size).toBe(0);
    expect((await h.runtime.tick()).reason).toContain('stopped');
  } finally { h.close(); interval.mockRestore(); clear.mockRestore(); }
});

test('disable cancels an in-flight cycle even if immediately re-enabled; already-open outcomes still grade', async () => {
  let release!: (r: Response) => void;
  let calls = 0, signal: AbortSignal | null = null;
  const h = setup((async (_url: unknown, init?: RequestInit) => { calls++; signal = init?.signal as AbortSignal; return await new Promise<Response>(r => { release = r; }); }) as unknown as typeof fetch);
  try {
    const cycle = h.runtime.tick();
    h.runtime.disable(); expect(signal!.aborted).toBe(true);
    h.runtime.enable({ confirm: 'ENABLE AGENT SHADOW' });
    release(response()); await cycle;
    expect(calls).toBe(1); expect(h.runtime.status().personaPending).toBe(0);
    expect(h.runtime.status().requests.used).toBe(1);
    // A separate successful cycle opens evidence; disabling must not abandon it.
    (h.runtime as any).geminiFetch = async () => response();
    await h.runtime.tick(); h.runtime.disable(); h.advance(900000);
    expect(h.runtime.gradeOutcomes()).toBe(4);
  } finally { h.close(); }
});

test('stale, invalid, future and pre-expiry marks cannot grade; overdue endpoints stay censored', async () => {
  const h = setup();
  try {
    await h.runtime.tick(); h.advance(900000);
    const obs = (mark: number, time: number) => ({ symbol: 'BTC', mark, time: new Date(time).toISOString(), fundingRate: null, equity: null });
    for (const o of [obs(101, h.time() - 60001), obs(101, h.time() - 1), obs(101, h.time() + 1), obs(NaN, h.time()), obs(0, h.time())]) {
      h.observe(o); expect(h.runtime.gradeOutcomes()).toBe(0);
    }
    h.advance(60001); h.observe(obs(101, h.time()));
    expect(h.runtime.gradeOutcomes()).toBe(4);
    expect(h.journal.list({ limit: 100 }).filter(e => e.inputs?.grade === 'censored')).toHaveLength(4);
    expect(h.runtime.status().execution.stats.graded).toBe(0);
  } finally { h.close(); }
});

test('missing observations can recover within 60s but feed failures still censor after tolerance', async () => {
  const h = setup();
  try {
    await h.runtime.tick(); h.advance(900000);
    const realContext = (h.runtime as any).context;
    (h.runtime as any).context = () => [];
    expect(h.runtime.gradeOutcomes()).toBe(0);
    h.advance(15000); (h.runtime as any).context = realContext;
    expect(h.runtime.gradeOutcomes()).toBe(4);
    const outcomes = h.journal.list({ limit: 100 }).filter(e => e.decision === 'agent-outcome');
    expect(outcomes).toHaveLength(4);
    expect(outcomes.every(e => e.inputs.markObservedAt === new Date(h.time()).toISOString())).toBe(true);
    await h.runtime.tick(); h.advance(960001);
    (h.runtime as any).context = () => { throw new Error('feed unavailable'); };
    expect(h.runtime.gradeOutcomes()).toBe(4);
    expect(h.journal.list({ limit: 100 }).filter(e => e.inputs?.grade === 'censored')).toHaveLength(4);
    expect(h.runtime.status().execution.stats.graded).toBe(1);
  } finally { h.close(); }
});

test('every retry/fallback reserves durably before HTTP; the exact cap prevents further fallback', async () => {
  const timeout = spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { queueMicrotask(fn); return 0; }) as any);
  let h: ReturnType<typeof setup>;
  const seen: { url: string; used: number }[] = [];
  h = setup((async (url: unknown) => { seen.push({ url: String(url), used: h.runtime.status().requests.used }); return new Response('', { status: 503 }); }) as unknown as typeof fetch, { agents, dailyRequestCap: 4 });
  try {
    await h.runtime.tick();
    expect(seen.map(s => s.used)).toEqual([1, 2, 3, 4]);
    expect(seen.map(s => s.url.includes('/fallback:'))).toEqual([false, false, false, true]);
    await h.runtime.tick(); expect(seen).toHaveLength(4);
    expect(h.runtime.status().requests.used).toBe(4);
    expect(h.journal.list({ limit: 100 }).filter(e => e.rationale.includes('cap reached'))).toHaveLength(1);
  } finally { h.close(); timeout.mockRestore(); }
});

test('fallback successes and transport failures each consume their own attempt', async () => {
  let h: ReturnType<typeof setup>, calls = 0;
  h = setup((async () => {
    calls++; expect(h.runtime.status().requests.used).toBe(calls);
    if (calls === 1) throw new Error('transport failed');
    return response();
  }) as unknown as typeof fetch, { agents });
  try {
    expect((await h.runtime.tick()).proposals).toBe(1);
    expect(calls).toBe(2);
    expect(h.journal.list({ limit: 20 }).find(e => e.decision === 'agent-proposal')!.inputs.model).toBe('fallback');
  } finally { h.close(); }
});

test('attempts spanning UTC midnight are charged on dispatch day, not response day', async () => {
  let h: ReturnType<typeof setup>, calls = 0;
  h = setup((async () => { calls++; if (calls === 1) { h.advance(1000); return new Response('', { status: 404 }); } return response(); }) as unknown as typeof fetch, { agents, dailyRequestCap: 3 });
  try {
    h.advance(86400000 - 1000); await h.runtime.tick();
    expect(h.store.get('agentRequests:2026-11-01')).toBe(1);
    expect(h.store.get('agentRequests:2026-11-02')).toBe(1);
    await h.runtime.tick(); await h.runtime.tick(); await h.runtime.tick();
    expect(h.store.get('agentRequests:2026-11-02')).toBe(3);
    expect(calls).toBe(4);
  } finally { h.close(); }
});

test('stop during retry backoff prevents retries and fallback even after restart', async () => {
  let wake!: () => void;
  const timeout = spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { wake = fn; return 0; }) as any);
  let calls = 0;
  const h = setup((async () => { calls++; return new Response('', { status: 503 }); }) as unknown as typeof fetch, { agents });
  try {
    const cycle = h.runtime.tick();
    // Let the first response enter retry backoff without advancing real time.
    await Promise.resolve(); await Promise.resolve();
    expect(typeof wake).toBe('function');
    h.runtime.stop(); h.runtime.start(); wake(); await cycle;
    expect(calls).toBe(1); expect(h.runtime.status().requests.used).toBe(1);
    expect(h.runtime.status().personaPending).toBe(0);
  } finally { h.close(); timeout.mockRestore(); }
});

test('no executor is exposed honestly and unlock cannot enable an unavailable path', () => {
  const h = setup();
  try {
    expect(h.runtime.status().execution.executorWired).toBe(false);
    expect(() => h.runtime.unlock({ confirm: 'UNLOCK AGENT PAPER EXECUTION' })).toThrow('no executor');
    expect(h.store.get('agentExecEnabled')).not.toBe(true);
  } finally { h.close(); }
});

test('legacy nonzero request counts fail closed for that day without rewriting history', async () => {
  let calls = 0;
  const h = setup((async () => { calls++; return response(); }) as unknown as typeof fetch, { agents });
  try {
    h.store.set('agentRequests:2026-11-01', 2);
    expect((await h.runtime.tick()).reason).toContain('Legacy request count');
    expect(calls).toBe(0);
    expect(h.store.get('agentRequests:2026-11-01')).toBe(2);
    expect(h.store.get('agentRequestAccountingVersion:2026-11-01')).toBeNull();
    expect(h.runtime.status().requests.accountingBlockedReason).toContain('Legacy');
    h.advance(86400000); await h.runtime.tick();
    expect(calls).toBe(1);
    expect(h.store.get('agentRequests:2026-11-02')).toBe(1);
    expect(h.store.get('agentRequestAccountingVersion:2026-11-02')).toBe(1);
    expect(h.store.get('agentRequests:2026-11-01')).toBe(2);
  } finally { h.close(); }
});

test('retry and fallback recheck timestamp before reserving another attempt', async () => {
  for (const status of [503, 404]) {
    let wake!: () => void;
    const timeout = spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { wake = fn; return 0; }) as any);
    let calls = 0, h: ReturnType<typeof setup>;
    h = setup((async () => { calls++; h.advance(60001); return new Response('', { status }); }) as unknown as typeof fetch, { agents });
    try {
      const cycle = h.runtime.tick(); await Promise.resolve(); await Promise.resolve();
      if (status === 503) wake();
      await cycle;
      expect(calls).toBe(1); expect(h.runtime.status().requests.used).toBe(1);
      expect(h.runtime.status().personaPending).toBe(0);
    } finally { h.close(); timeout.mockRestore(); }
  }
});

test('slow third persona cannot turn earlier votes into a stale quorum or paper order', async () => {
  let calls = 0, executions = 0, h: ReturnType<typeof setup>;
  h = setup((async () => { if (++calls === 3) h.advance(61000); return response(); }) as unknown as typeof fetch,
    { execute: async () => { executions++; } });
  try {
    h.store.set('agentExecEnabled', true); h.store.set('agentAllocationPct', 1);
    const result = await h.runtime.tick();
    expect(result.proposals).toBe(2); expect(result.shadowsOpened).toBe(0);
    expect(h.runtime.status().pendingShadow).toBe(0); expect(executions).toBe(0);
    expect(h.journal.list({ botId: 'agent-ensemble', limit: 20 }).some(e => e.decision === 'agent-proposal')).toBe(false);
  } finally { h.close(); }
});

test('reservation storage failure dispatches no HTTP and cannot escape through fallback', async () => {
  let calls = 0;
  const h = setup((async () => { calls++; return response(); }) as unknown as typeof fetch, { agents });
  try {
    h.store.db.exec("CREATE TRIGGER reject_reservation BEFORE INSERT ON state WHEN NEW.key LIKE 'agentRequests:%' BEGIN SELECT RAISE(ABORT, 'request storage failed'); END");
    await h.runtime.tick();
    expect(calls).toBe(0); expect(h.runtime.status().requests.used).toBe(0);
    expect(h.journal.list({ limit: 20 }).some(e => e.rationale.includes('request storage failed'))).toBe(true);
  } finally { h.close(); }
});

const pricedResponse = () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ direction: 'long', confidence: .8, horizonSeconds: 900, rationale: 'test' }) }] } }],
  usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 20, candidatesTokenCount: 10, thoughtsTokenCount: 5, totalTokenCount: 115 } });
const rate = { inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 2_000_000, cachedMicrosPerMillion: 500_000, reserveMicros: 300 };
const policy = (dailyMicros: number, reserveMicros = 300) => JSON.stringify({ version: 'synthetic-v1', dailyMicros, models: { primary: { ...rate, reserveMicros }, fallback: { ...rate, reserveMicros } } });

test('model spend reserves with request accounting and charges cached, output and thought tokens', async () => {
  let calls = 0, h: ReturnType<typeof setup>;
  h = setup((async () => {
    calls++;
    expect(h.runtime.status().usage.encumberedMicros).toBe(300);
    return pricedResponse();
  }) as unknown as typeof fetch, { agents, spendPolicy: policy(400) });
  try {
    await h.runtime.tick();
    expect(h.runtime.status().usage).toMatchObject({ estimatedMicros: 120, encumberedMicros: 120, reportedTokens: 115, unknown: 0 });
    expect((await h.runtime.tick()).reason).toContain('exceed the daily spend limit');
    expect(calls).toBe(1);
    expect(h.runtime.status().requests.used).toBe(1);
    expect(h.store.db.query('SELECT provider, model, role, policy_version, estimated_micros FROM agent_model_attempts').get())
      .toEqual({ provider: 'gemini', model: 'primary', role: 'agent-test-a', policy_version: 'synthetic-v1', estimated_micros: 120 });
  } finally { h.close(); }
});

test('unpriced responses keep their reservation and a new UTC day can reserve again', async () => {
  let calls = 0;
  const h = setup((async () => { calls++; return response(); }) as unknown as typeof fetch, { agents, spendPolicy: policy(300) });
  try {
    await h.runtime.tick();
    expect(h.runtime.status().usage).toMatchObject({ estimatedMicros: null, encumberedMicros: 300, unknown: 1 });
    expect((await h.runtime.tick()).reason).toContain('spend limit');
    h.advance(86400000);
    await h.runtime.tick();
    expect(calls).toBe(2);
    expect(h.store.db.query('SELECT COUNT(*) AS attempts FROM agent_model_attempts').get()).toEqual({ attempts: 2 });
  } finally { h.close(); }
});

test('accounting blocks a wrong price bound, malformed policy and a partially accounted day', async () => {
  for (const scenario of ['breach', 'malformed', 'legacy'] as const) {
    let calls = 0;
    const h = setup((async () => { calls++; return pricedResponse(); }) as unknown as typeof fetch,
      { agents, spendPolicy: scenario === 'malformed' ? '{' : policy(500, 100) });
    try {
      if (scenario === 'legacy') {
        h.store.set('agentRequests:2026-11-01', 1);
        h.store.set('agentRequestAccountingVersion:2026-11-01', 1);
      }
      if (scenario === 'breach') await h.runtime.tick();
      expect((await h.runtime.tick()).reason).toContain({ breach: 'exceeded its reservation', malformed: 'Invalid ALGORY_AGENT_SPEND_POLICY', legacy: 'untracked' }[scenario]);
      expect(calls).toBe(scenario === 'breach' ? 1 : 0);
    } finally { h.close(); }
  }
});
