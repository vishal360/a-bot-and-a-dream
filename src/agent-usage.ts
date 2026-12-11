import type { Database } from 'bun:sqlite';
import { canonicalBytes, isIso, sha256Hex, strictJsonParse } from './paper-release-manifest';

type Rate = { inputMicrosPerMillion: number; outputMicrosPerMillion: number; cachedMicrosPerMillion: number; reserveMicros: number };
type Policy = { version: string; dailyMicros: number; models: Record<string, Rate> };
type Reservation = { id: string; rate: Rate | null };
type Usage = { prompt: number; cached: number; output: number; thoughts: number };
type Outcome = 'response' | 'unverified-model' | 'http-error' | 'transport-error';
const hasResponseBody = (outcome: string | null) => outcome === 'response' || outcome === 'unverified-model';
export class AgentSpendBlocked extends Error {}

const modelName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const fields = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const within = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const maxRate = 1_000_000_000;
const maxDailyMicros = 1_000_000_000;
const rateKeys = ['inputMicrosPerMillion', 'outputMicrosPerMillion', 'cachedMicrosPerMillion', 'reserveMicros'] as const;
const rateOf = (value: unknown): Rate | null => {
  const rate = fields(value);
  return rate && Object.keys(rate).length === rateKeys.length && rateKeys.every(key => within(rate[key], maxRate)) && rate.reserveMicros ? rate as Rate : null;
};

function parsePolicy(text: string): Policy {
  if (text.length > 16_384) throw new Error('Policy too large');
  const policy = fields(JSON.parse(text)), models = fields(policy?.models);
  if (!policy || Object.keys(policy).length !== 3 || typeof policy.version !== 'string' || !modelName.test(policy.version) ||
      !within(policy.dailyMicros, maxDailyMicros) || !models || !Object.keys(models).length) throw new Error('Invalid policy');
  const rates: Record<string, Rate> = Object.create(null);
  for (const [model, value] of Object.entries(models)) {
    const rate = rateOf(value);
    if (!modelName.test(model) || !rate) throw new Error('Invalid model rate');
    rates[model] = rate;
  }
  return { version: policy.version, dailyMicros: policy.dailyMicros, models: rates };
}

export function normalizeGeminiUsage(raw: unknown): Usage | null {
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

export type ShadowPricingPin = Readonly<{ bytes: Uint8Array; sha256: string }>;

/** Synthetic, single-model role: obtain the expected card independently of the snapshot being priced. */
function readFrozenShadowPricing(pin: ShadowPricingPin) {
  if (!(pin?.bytes instanceof Uint8Array) || pin.bytes.length > 32_768) throw new Error('Invalid frozen shadow pricing');
  const bytes = new Uint8Array(pin.bytes);
  if (sha256Hex(bytes) !== pin.sha256) throw new Error('Frozen shadow pricing differs from its independent pin');
  const plan = fields(strictJsonParse(bytes));
  if (!plan || Object.keys(plan).length !== 5 || plan.schema !== 'algory-shadow-model-pricing-fixture-v1' ||
      typeof plan.role !== 'string' || !modelName.test(plan.role) || plan.provider !== 'gemini' || typeof plan.model !== 'string' || !modelName.test(plan.model) ||
      !fields(plan.policy)) throw new Error('Invalid frozen shadow pricing scope');
  const policy = parsePolicy(JSON.stringify(plan.policy));
  const rate = policy.models[plan.model];
  if (!rate) throw new Error('Frozen shadow pricing has no card for the dispatched model');
  return { role: plan.role, model: plan.model, version: policy.version, rate };
}

type ShadowCostWindow = { role: string; from: string; to: string };
type ShadowCostScope = ShadowCostWindow & { snapshotSha256: string };

/** Read one frozen plan for all windows in a paired replay on the same snapshot. */
export function shadowModelCostReadback(db: Database, snapshotSha256: string, pricing?: ShadowPricingPin) {
  const frozen = pricing === undefined ? undefined : readFrozenShadowPricing(pricing);
  return (window: ShadowCostWindow) => readShadowCostWindow(db, { ...window, snapshotSha256 }, frozen);
}

export function exportShadowModelCosts(db: Database, input: ShadowCostScope, pricing?: ShadowPricingPin) {
  return shadowModelCostReadback(db, input.snapshotSha256, pricing)(input);
}

/** Window over the complete dedicated experiment role in a caller-pinned database snapshot. */
function readShadowCostWindow(db: Database, input: ShadowCostScope, frozen?: ReturnType<typeof readFrozenShadowPricing>) {
  if (!modelName.test(input.role) || !isIso(input.from) || !isIso(input.to) || input.from >= input.to ||
      !/^[a-f0-9]{64}$/.test(input.snapshotSha256)) {
    throw new Error('Invalid shadow usage evidence window');
  }
  if (frozen && frozen.role !== input.role) throw new Error('Invalid frozen shadow pricing scope');
  type LedgerRow = { id: string; day: string; created_at: string; provider: string; model: string; policy_version: string | null;
    rate: string | null; reserved_micros: number | null; outcome: string | null; usage: string | null; estimated_micros: number | null };
  const rows = db.query<LedgerRow, [string, string, string]>(`SELECT id, day, created_at, provider, model, policy_version,
    rate, reserved_micros, outcome, usage, estimated_micros FROM agent_model_attempts
    WHERE role=? AND created_at>=? AND created_at<? ORDER BY created_at, id LIMIT 10001`).all(input.role, input.from, input.to);
  if (rows.length > 10_000) throw new Error('Shadow usage window exceeds the attempt limit');
  let total = 0n, unpriced = 0;
  const attempts = rows.map(row => {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(row.id) || !isIso(row.created_at) || row.day !== row.created_at.slice(0, 10) ||
        row.provider !== 'gemini' || !modelName.test(row.model) ||
        ![null, 'response', 'unverified-model', 'http-error', 'transport-error'].includes(row.outcome)) throw new Error('Invalid shadow usage ledger row');
    const rate = row.rate === null ? null : rateOf(strictJsonParse(new TextEncoder().encode(row.rate)));
    if (row.rate !== null && (!rate || row.reserved_micros !== rate.reserveMicros || !row.policy_version || !modelName.test(row.policy_version))) {
      throw new Error('Invalid stored shadow rate');
    }
    if (frozen) {
      if (row.model !== frozen.model) throw new Error('Shadow model differs from frozen dispatch');
      if (!rate || row.policy_version !== frozen.version || rateKeys.some(key => rate[key] !== frozen.rate[key]))
        throw new Error('Shadow rate differs from frozen card');
    }
    const usage = row.usage === null ? null : fields(strictJsonParse(new TextEncoder().encode(row.usage)));
    const count = (n: unknown): n is number => within(n, 10_000_000);
    if (row.usage !== null && (!usage || Object.keys(usage).length !== 4 || !count(usage.prompt) || !count(usage.cached) ||
        !count(usage.output) || !count(usage.thoughts) || usage.cached > usage.prompt || !hasResponseBody(row.outcome))) throw new Error('Invalid stored shadow token usage');
    const estimated = row.outcome === 'response' && rate && usage ? estimateMicros(usage as Usage, rate) : null;
    if (row.estimated_micros !== estimated) throw new Error('Model estimate does not match stored rates and usage');
    if (estimated === null) unpriced++;
    else total += BigInt(estimated);
    return { id: row.id, createdAt: row.created_at, provider: row.provider, model: row.model, outcome: row.outcome,
      policyVersion: row.policy_version, rate, usage, estimatedMicros: estimated };
  });
  const receipt = { schema: 'algory-shadow-model-cost-receipt-v1', scope: input, currency: 'USD',
    attempts, unpriced, costMicros: attempts.length && !unpriced ? total.toString() : null, billedCostVerified: false } as const;
  return { ...receipt, sha256: sha256Hex(canonicalBytes(receipt)) };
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
    // A provider can report tokens for a different model. Keep its usage and the
    // original reservation, but the requested model's rate cannot price that response.
    const usage = hasResponseBody(outcome) ? normalizeGeminiUsage(metadata) : null;
    const estimate = outcome === 'response' && usage && reservation.rate ? estimateMicros(usage, reservation.rate) : null;
    const result = this.db.query(`UPDATE agent_model_attempts SET outcome=?, usage=?, estimated_micros=?
      WHERE id=? AND outcome IS NULL`).run(outcome, usage ? JSON.stringify(usage) : null, estimate, reservation.id);
    if (result.changes !== 1) throw new Error('Model attempt accounting could not be finalized exactly once');
  }
}
