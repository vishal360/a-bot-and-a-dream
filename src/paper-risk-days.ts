import type { Store } from './store';
import type { Fill } from './ledger';
import { paperBalance, type FundingEvent, type LedgerEvents } from './paper-ledger';
import { units } from './paper-math';

type Session = { capital: number; createdAt: string };
export type PaperRiskDay = {
  version: 1; day: string; equityMicros: string; recordedAt: string;
  kind: 'flat-ledger-boundary' | 'session-inception' | 'first-observed' | 'legacy-unverified';
  midnightVerified: boolean; cashFlowPolicy: 'fixed-capital-no-transfers';
  openingFundingIds?: string[]; // Absent on historical v1 baselines.
  evidenceSha256: string; sha256: string;
};
const hash = (value: unknown) => new Bun.CryptoHasher('sha256').update(JSON.stringify(value)).digest('hex');
type Reconciliation = { version: 1; day: string; baselineSha256: string; fundingSha256: string; fundingIds?: string[]; correctedEquityMicros: string; effectiveEquityMicros: string; recordedAt: string; sha256: string };
function boundary(day: string) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Invalid UTC risk day');
  const ms = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) throw new Error('Invalid UTC risk day');
  return ms;
}
function money(value: unknown): value is string {
  return typeof value === 'string' && /^-?(0|[1-9]\d{0,15})$/.test(value) &&
    BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER) && BigInt(value) >= -BigInt(Number.MAX_SAFE_INTEGER);
}

function openingEvidenceHash(session: Session, prior: Fill[], openingEvents: LedgerEvents | undefined,
  kind: PaperRiskDay['kind'], observedEquityMicros: string | null) {
  return hash({ session: { capital: session.capital, createdAt: session.createdAt }, prior, openingEvents, kind, observedEquityMicros });
}

function matchesOpeningEvidence(baseline: PaperRiskDay, session: Session, prior: Fill[], events: LedgerEvents) {
  const observed = baseline.kind === 'first-observed' ? baseline.equityMicros : null;
  const matches = (input: LedgerEvents | undefined) =>
    openingEvidenceHash(session, prior, input, baseline.kind, observed) === baseline.evidenceSha256;
  if (matches(events)) return true;
  // v1 callers could omit either empty list, and pre-funding v1 omitted
  // openingEvents entirely. Never drop a nonempty list to match a hash.
  const fundingForms = events.funding?.length ? [events.funding] : [undefined, []];
  const flowForms = events.cashFlows?.length ? [events.cashFlows] : [undefined, []];
  return fundingForms.some(funding => flowForms.some(cashFlows => matches({ funding, cashFlows }))) ||
    (!events.funding?.length && !events.cashFlows?.length && matches(undefined));
}

function validIds(ids: unknown): ids is string[] {
  return Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length > 0) &&
    new Set(ids).size === ids.length;
}

// Return only funding proven to belong to the immutable opening ledger.
function originalOpeningEvents(baseline: PaperRiskDay, session: Session, prior: Fill[], opening: LedgerEvents): LedgerEvents {
  const matches = (events: LedgerEvents) => matchesOpeningEvidence(baseline, session, prior, events);
  if (baseline.openingFundingIds !== undefined) {
    const ids = new Set(baseline.openingFundingIds);
    const original = { funding: opening.funding?.filter(f => ids.has(f.id)), cashFlows: opening.cashFlows };
    if (ids.size === (original.funding?.length ?? 0) && matches(original)) return original;
  } else {
    // Historical records have no ID list. A timestamp is only a candidate
    // inventory: it cannot prove when an asynchronous fetch committed.
    if (matches(opening)) return opening;
    const original = { funding: opening.funding?.filter(f => Date.parse(f.recordedAt) <= Date.parse(baseline.recordedAt)), cashFlows: opening.cashFlows };
    if (matches(original)) return original;
    const emptyFunding = { funding: [], cashFlows: opening.cashFlows };
    if (matches(emptyFunding)) return emptyFunding;
  }
  throw new Error('Opening evidence provenance conflicts with immutable baseline');
}

/** Local fixed-capital paper evidence, NOT venue reconciliation or funding accounting. */
export class PaperRiskDays {
  constructor(private store: Store) {
    store.db.exec('CREATE TABLE IF NOT EXISTS paper_risk_days (day TEXT PRIMARY KEY,payload TEXT NOT NULL)');
    store.db.exec('CREATE TABLE IF NOT EXISTS paper_risk_reconciliations (day TEXT PRIMARY KEY,payload TEXT NOT NULL)');
  }
  get(day: string): PaperRiskDay | null {
    boundary(day);
    const row = this.store.db.query('SELECT payload FROM paper_risk_days WHERE day=?').get(day) as { payload: string } | null;
    if (!row) return null;
    const record = JSON.parse(row.payload) as PaperRiskDay;
    const { sha256, ...content } = record;
    if (record.version !== 1 || record.day !== day || !money(record.equityMicros) || sha256 !== hash(content) ||
      typeof record.evidenceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.evidenceSha256) ||
      typeof record.recordedAt !== 'string' || !Number.isFinite(Date.parse(record.recordedAt)) || new Date(record.recordedAt).toISOString().slice(0, 10) !== day ||
      record.cashFlowPolicy !== 'fixed-capital-no-transfers' || record.midnightVerified !== (record.kind === 'flat-ledger-boundary') ||
      !['flat-ledger-boundary', 'session-inception', 'first-observed', 'legacy-unverified'].includes(record.kind)) throw new Error('Invalid paper risk baseline evidence');
    if (record.openingFundingIds !== undefined && !validIds(record.openingFundingIds)) throw new Error('Invalid opening funding identities');
    const old = this.store.get(`paperBaselineMicros:${day}`);
    if (old !== record.equityMicros) throw new Error('Conflicting immutable paper risk baseline');
    return record;
  }
  ensure(day: string, equity: bigint | null, fills: Fill[], session: Session, now = Date.now(), events: LedgerEvents = {}) {
    const start = boundary(day);
    if (!Number.isSafeInteger(now) || new Date(now).toISOString().slice(0, 10) !== day) throw new Error('Current UTC risk day required');
    return this.store.db.transaction(() => {
      const prior = fills.filter(f => Date.parse(f.time) < start);
      const openingEvents = { funding: events.funding?.filter(f => Date.parse(f.time) < start), cashFlows: events.cashFlows?.filter(f => Date.parse(f.time) < start) };
      const previous = this.get(day);
      if (previous) {
        // A fetch can start before the baseline and commit afterward. Compare the
        // ledger evidence actually sealed, rather than the fetch's recordedAt.
        const original = originalOpeningEvents(previous, session, prior, openingEvents);
        if (!this.reconciled(previous, openingEvents.funding ?? []) && (original.funding?.length ?? 0) !== (openingEvents.funding?.length ?? 0))
          throw new Error('Delayed funding changes the immutable opening baseline; reconciliation required');
        return previous;
      }
      const created = Date.parse(session.createdAt), capital = units(session.capital, 6);
      if (!Number.isFinite(created) || created > now || capital <= 0n) throw new Error('Invalid paper session provenance');
      const opening = paperBalance(prior, session.capital, openingEvents);
      const flat = [...opening.inventory.values()].every(p => p.quantity === 0n);
      const legacyMicros = this.store.get(`paperBaselineMicros:${day}`), legacyDollars = this.store.get(`paperBaseline:${day}`);
      let amount: bigint, kind: PaperRiskDay['kind'];
      if (legacyMicros !== null || legacyDollars !== null) {
        if (legacyMicros !== null && !money(legacyMicros)) throw new Error('Invalid legacy paper risk baseline');
        amount = legacyMicros === null ? units(legacyDollars, 6) : BigInt(legacyMicros);
        kind = 'legacy-unverified'; // Never silently certify or rebase an existing policy.
      } else if (created <= start && flat) {
        amount = opening.cash; kind = 'flat-ledger-boundary';
      } else if (created >= start && prior.length === 0) {
        amount = capital; kind = 'session-inception'; // Known initial capital, not midnight equity.
      } else {
        if (equity === null) return null; // An open overnight position needs a mark; do not invent one.
        amount = equity; kind = 'first-observed';
      }
      if (!money(amount.toString())) throw new Error('Paper risk baseline overflow');
      const openingFundingIds = (openingEvents.funding ?? []).map(f => f.id);
      if (!validIds(openingFundingIds)) throw new Error('Invalid opening funding identities');
      const content: Omit<PaperRiskDay, 'sha256'> = {
        version: 1, day, equityMicros: amount.toString(), recordedAt: new Date(now).toISOString(), kind,
        midnightVerified: kind === 'flat-ledger-boundary', cashFlowPolicy: 'fixed-capital-no-transfers',
        openingFundingIds,
        evidenceSha256: openingEvidenceHash(session, prior, openingEvents, kind, kind === 'first-observed' ? amount.toString() : null),
      };
      const record: PaperRiskDay = { ...content, sha256: hash(content) };
      this.store.db.query('INSERT INTO paper_risk_days VALUES (?,?)').run(day, JSON.stringify(record));
      this.store.set(`paperBaselineMicros:${day}`, amount.toString());
      this.store.audit('PAPER_RISK_DAY', `${day}: ${kind}; fixed-capital local ledger only`);
      return record;
    }).immediate();
  }
  private reconciled(baseline: PaperRiskDay, funding: FundingEvent[], allowNewFunding = false): Reconciliation | null {
    const row = this.store.db.query('SELECT payload FROM paper_risk_reconciliations WHERE day=?').get(baseline.day) as { payload: string } | null;
    if (!row) return null;
    const r = JSON.parse(row.payload) as Reconciliation, { sha256, ...content } = r;
    if (r.version !== 1 || r.day !== baseline.day || r.baselineSha256 !== baseline.sha256 || sha256 !== hash(content) ||
      !money(r.correctedEquityMicros) || !money(r.effectiveEquityMicros) || !Number.isFinite(Date.parse(r.recordedAt)) ||
      BigInt(r.effectiveEquityMicros) < BigInt(r.correctedEquityMicros) || BigInt(r.effectiveEquityMicros) < BigInt(baseline.equityMicros))
      throw new Error('Invalid paper baseline reconciliation evidence');
    if (r.fundingIds !== undefined && !validIds(r.fundingIds)) throw new Error('Invalid reconciliation funding identities');
    if (r.fundingSha256 === hash(funding)) return r;
    if (allowNewFunding) {
      const ids = r.fundingIds && new Set(r.fundingIds);
      const previous = ids ? funding.filter(f => ids.has(f.id))
        : funding.filter(f => Date.parse(f.recordedAt) <= Date.parse(r.recordedAt));
      if (hash(previous) === r.fundingSha256 || (!ids && hash([]) === r.fundingSha256)) return r;
      throw new Error('Previously reconciled funding evidence missing or changed');
    }
    throw new Error('Delayed funding changes the reconciled opening baseline; reconciliation required');
  }
  effective(day: string, events: LedgerEvents) {
    const baseline = this.get(day);
    if (!baseline) return null;
    const start = boundary(day);
    const funding = events.funding?.filter(f => Date.parse(f.time) < start) ?? [];
    return this.reconciled(baseline, funding)?.effectiveEquityMicros ?? baseline.equityMicros;
  }
  /** Explicit, conservative repair for delayed funding only. Never rewrite a locked baseline. */
  reconcile(fills: Fill[], session: Session, events: LedgerEvents, now = Date.now()) {
    return this.store.db.transaction(() => {
      const halt = this.store.get('paperBaselineIssue') ?? this.store.db.query("SELECT time,detail FROM audit WHERE action='PAPER_BASELINE_HALT' ORDER BY id DESC LIMIT 1").get() as { time?: string; detail?: string; day?: string; error?: string } | null;
      if (!this.store.get('paperBaselineHalt')) throw new Error('No paper baseline halt to reconcile');
      if (!(halt?.error ?? halt?.detail)?.startsWith('Delayed funding changes')) throw new Error('Baseline integrity requires manual evidence repair; cannot clear this halt');
      const day = halt?.day ?? halt?.time?.slice(0, 10);
      if (!day) throw new Error('Baseline halt provenance required');
      const baseline = this.get(day), start = boundary(day);
      if (!baseline || baseline.kind !== 'flat-ledger-boundary' || Date.parse(session.createdAt) > start)
        throw new Error('Exact flat opening evidence required; overnight baselines cannot be reconciled automatically');
      const prior = fills.filter(f => Date.parse(f.time) < start);
      const funding = events.funding?.filter(f => Date.parse(f.time) < start) ?? [];
      const cashFlows = events.cashFlows?.filter(f => Date.parse(f.time) < start);
      if (cashFlows?.length) throw new Error('Transfer provenance required');
      const originalEvents = originalOpeningEvents(baseline, session, prior, { funding, cashFlows });
      const original = paperBalance(prior, session.capital, originalEvents);
      const corrected = paperBalance(prior, session.capital, { funding, cashFlows });
      if ([...corrected.inventory.values()].some(p => p.quantity !== 0n) || original.cash.toString() !== baseline.equityMicros)
        throw new Error('Opening ledger conflicts with immutable baseline');

      const previous = this.reconciled(baseline, funding, true);
      const previousEffective = previous ? BigInt(previous.effectiveEquityMicros) : original.cash;
      const effective = [corrected.cash, original.cash, previousEffective].reduce((a, b) => a > b ? a : b);
      const fundingIds = funding.map(f => f.id);
      if (!validIds(fundingIds)) throw new Error('Invalid reconciliation funding identities');
      const content = { version: 1 as const, day, baselineSha256: baseline.sha256, fundingSha256: hash(funding), fundingIds,
        correctedEquityMicros: corrected.cash.toString(), effectiveEquityMicros: effective.toString(), recordedAt: new Date(now).toISOString() };
      this.store.db.query('INSERT OR REPLACE INTO paper_risk_reconciliations VALUES (?,?)').run(day, JSON.stringify({ ...content, sha256: hash(content) }));
      this.store.audit('PAPER_BASELINE_RECONCILED', JSON.stringify(content));
      this.store.set('paperBaselineHalt', false); this.store.set('paperBaselineIssue', null);
      return content;
    }).immediate();
  }
  status(day = new Date().toISOString().slice(0, 10)) {
    try {
      return { current: this.get(day), blocked: !!this.store.get('paperBaselineHalt'), transfersEnabled: false,
        perpetualAccountingComplete: false, automationAuthorized: false,
        error: this.store.get('paperBaselineHalt') ? this.store.get('paperBaselineIssue')?.error ?? 'A prior paper baseline halt needs explicit reconciliation' : null as string | null };
    } catch (error) {
      return { current: null, blocked: true, transfersEnabled: false, perpetualAccountingComplete: false,
        automationAuthorized: false, error: (error as Error).message };
    }
  }
}