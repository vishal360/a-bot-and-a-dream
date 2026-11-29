import type { Database } from 'bun:sqlite';

type Rate = { inputMicrosPerMillion: number; outputMicrosPerMillion: number; cachedMicrosPerMillion: number; reserveMicros: number };
type Policy = { version: string; dailyMicros: number; models: Record<string, Rate> };
type Reservation = { id: string; rate: Rate | null };
type Usage = { prompt: number; cached: number; output: number; thoughts: number };
type Outcome = 'response' | 'http-error' | 'transport-error';
export class AgentSpendBlocked extends Error {}

const modelName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const fields = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const within = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const maxRate = 1_000_000_000;
const maxDailyMicros = 1_000_000_000;
const rateKeys = ['inputMicrosPerMillion', 'outputMicrosPerMillion', 'cachedMicrosPerMillion', 'reserveMicros'] as const;

function parsePolicy(text: string): Policy {
  if (text.length > 16_384) throw new Error('Policy too large');
  const policy = fields(JSON.parse(text)), models = fields(policy?.models);
  if (!policy || Object.keys(policy).length !== 3 || typeof policy.version !== 'string' || !modelName.test(policy.version) ||
      !within(policy.dailyMicros, maxDailyMicros) || !models || !Object.keys(models).length) throw new Error('Invalid policy');
  const rates: Record<string, Rate> = Object.create(null);
  for (const [model, value] of Object.entries(models)) {
    const rate = fields(value);
    if (!modelName.test(model) || !rate || Object.keys(rate).length !== rateKeys.length ||
        !rateKeys.every(key => within(rate[key], maxRate)) || !rate.reserveMicros) throw new Error('Invalid model rate');
    rates[model] = rate as Rate;
  }
  return { version: policy.version, dailyMicros: policy.dailyMicros, models: rates };
}

function geminiUsage(raw: unknown): Usage | null {
  const metadata = fields(raw);
  if (!metadata) return null;
  const { promptTokenCount: prompt, totalTokenCount: total } = metadata;
  const cached = metadata.cachedContentTokenCount ?? 0, output = metadata.candidatesTokenCount ?? 0;
  const thoughts = metadata.thoughtsTokenCount ?? 0, tools = metadata.toolUsePromptTokenCount ?? 0;
  const valid = (count: unknown): count is number => within(count, 10_000_000);
  if (!valid(prompt) || !valid(total) || !valid(cached) || !valid(output) || !valid(thoughts) || tools !== 0 ||
      cached > prompt || prompt + output + thoughts !== total) return null;
  return { prompt, cached, output, thoughts };
}

function estimateMicros(usage: Usage, rate: Rate): number {
  const weighted = BigInt(usage.prompt - usage.cached) * BigInt(rate.inputMicrosPerMillion) +
    BigInt(usage.cached) * BigInt(rate.cachedMicrosPerMillion) +
    BigInt(usage.output + usage.thoughts) * BigInt(rate.outputMicrosPerMillion);
  return Number((weighted + 999_999n) / 1_000_000n);
}

// Shares the request-count transaction. Every attempted HTTP dispatch has a row,
// even if the process exits before a response or the provider reports no usage.
export class AgentUsageLedger {
  private policy?: Policy;
  private policyError: string | null = null;

  constructor(private db: Database, policyText: string | undefined) {
    if (policyText !== undefined) {
      try { this.policy = parsePolicy(policyText); }
      catch { this.policyError = 'Invalid ALGORY_AGENT_SPEND_POLICY; model requests blocked'; }
    }
    db.exec(`CREATE TABLE IF NOT EXISTS agent_model_attempts (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, created_at TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, role TEXT NOT NULL,
      policy_version TEXT, rate TEXT, reserved_micros INTEGER,
      outcome TEXT, usage TEXT, estimated_micros INTEGER);
      CREATE INDEX IF NOT EXISTS agent_model_attempts_day ON agent_model_attempts(day);`);
  }

  status(day: string, used: number) {
    const totals = this.db.query(`SELECT COUNT(*) AS tracked, COUNT(estimated_micros) AS priced, COUNT(usage) AS token_reports,
      SUM(estimated_micros) AS estimated, COALESCE(SUM(COALESCE(estimated_micros, reserved_micros)), 0) AS encumbered,
      SUM(json_extract(usage, '$.prompt') + json_extract(usage, '$.output') + json_extract(usage, '$.thoughts')) AS tokens,
      SUM(CASE WHEN reserved_micros IS NULL THEN 1 ELSE 0 END) AS unreserved,
      SUM(CASE WHEN estimated_micros > reserved_micros THEN 1 ELSE 0 END) AS breached
      FROM agent_model_attempts WHERE day=?`).get(day) as {
        tracked: number; priced: number; token_reports: number; tokens: number | null; estimated: number | null;
        encumbered: number; unreserved: number | null; breached: number | null;
      };
    const gap = Math.max(0, used - totals.tracked);
    const blockedReason = this.policyError ?? (!this.policy ? null :
      totals.tracked !== used || totals.unreserved ? 'Earlier attempts are unpriced or untracked; configured spend cap starts on a UTC day with complete accounting' :
      totals.breached ? 'Observed estimate exceeded its reservation; review the rate card before further calls' :
      totals.encumbered >= this.policy.dailyMicros ? 'Daily model spend limit reached' : null);
    return { estimatedMicros: totals.estimated, encumberedMicros: totals.encumbered,
      capMicros: this.policy?.dailyMicros ?? null, priced: totals.priced, unknown: totals.tracked - totals.priced + gap,
      reportedTokens: totals.tokens, tokenReports: totals.token_reports,
      policyVersion: this.policy?.version ?? null, blockedReason };
  }

  reserve(day: string, createdAt: string, model: string, role: string, used: number): Reservation {
    if (!this.db.inTransaction) throw new Error('Model spend must be reserved with the request counter');
    if (!modelName.test(model) || !modelName.test(role)) throw new Error('Invalid model attempt identity');
    const rate = this.policy?.models[model] ?? null;
    const budget = this.status(day, used);
    if (budget.blockedReason) throw new AgentSpendBlocked(budget.blockedReason);
    if (this.policy && (!rate || budget.encumberedMicros + rate.reserveMicros > this.policy.dailyMicros)) {
      throw new AgentSpendBlocked(rate ? 'Model request would exceed the daily spend limit' : 'Model has no configured spend reservation');
    }
    const id = crypto.randomUUID();
    this.db.query(`INSERT INTO agent_model_attempts
      (id,day,created_at,provider,model,role,policy_version,rate,reserved_micros) VALUES (?,?,?,'gemini',?,?,?,?,?)`)
      .run(id, day, createdAt, model, role, this.policy?.version ?? null, rate ? JSON.stringify(rate) : null, rate?.reserveMicros ?? null);
    return { id, rate };
  }

  finish(reservation: Reservation, outcome: Outcome, metadata?: unknown) {
    const usage = outcome === 'response' ? geminiUsage(metadata) : null;
    const estimate = usage && reservation.rate ? estimateMicros(usage, reservation.rate) : null;
    const result = this.db.query(`UPDATE agent_model_attempts SET outcome=?, usage=?, estimated_micros=?
      WHERE id=? AND outcome IS NULL`).run(outcome, usage ? JSON.stringify(usage) : null, estimate, reservation.id);
    if (result.changes !== 1) throw new Error('Model attempt accounting could not be finalized exactly once');
  }
}
