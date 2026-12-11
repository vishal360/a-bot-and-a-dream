/** Read-only BTC calendar arithmetic. Admission and market-data qualification happen separately. */
import { validateStageAWindow } from './btc-stage-a';
import { isIso } from './paper-release-manifest';
import type { ResearchTrials } from './research-trials';

const DAY = 86_400_000;
const STAGE_A_ENTRY = 'scripts/btc-stage-a.ts';
const MIDNIGHT = 8.64e15;
type Span = { fromMs: number; toMs: number };
type ProtectedSpan = Span & { id: string; reason: 'stage-a-use' | 'active-confirmation-reservation' | 'prospective-holdout' };
type ArchiveLane = { name: string; spans: Span[]; evidence: 'local-archive-inventory' | 'date-catalogue-only' | 'public-sample-calendar' };

const endOfPriorDay = (ms: number) => Math.floor(ms / DAY) * DAY;
const dayAtOrAfter = (ms: number) => Math.ceil(ms / DAY) * DAY;
const date = (ms: number) => new Date(ms).toISOString().split('T')[0];

function span(fromMs: unknown, toMs: unknown): Span {
  if (typeof fromMs !== 'number' || typeof toMs !== 'number' || !Number.isSafeInteger(fromMs) ||
      !Number.isSafeInteger(toMs) || fromMs < 0 || toMs <= fromMs || toMs > MIDNIGHT) throw new Error('Invalid protected interval or archive span');
  return { fromMs, toMs };
}

export function utcDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Expected a UTC date or date boundary');
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || date(parsed) !== value) throw new Error('Invalid UTC date');
  return parsed;
}

function utcInstant(value: unknown) {
  if (typeof value !== 'string' || !isIso(value)) throw new Error('Expected canonical UTC time with milliseconds');
  return Date.parse(value);
}

/** Both sides are selected inside one SQLite snapshot without reading trial result or holdout bytes. */
export function readProtectedBtcCalendar(registry: ResearchTrials): ProtectedSpan[] {
  return registry.db.transaction(() => {
    const groups = registry.db.query(`SELECT id, status,
      json_extract(terminal,'$.outcome') AS outcome,
      json_extract(identity,'$.config.stageAWindow.fromMs') AS used_from,
      json_extract(identity,'$.config.stageAWindow.toMs') AS used_to,
      json_extract(identity,'$.config.confirmationReservation.fromMs') AS reservation_from,
      json_extract(identity,'$.config.confirmationReservation.toMs') AS reservation_to
      FROM trial_groups WHERE lane='history-walkforward' AND json_extract(owner,'$.entry')=?
      ORDER BY seq`).all(STAGE_A_ENTRY) as {
        id: string; status: string; outcome: string | null; used_from: unknown; used_to: unknown;
        reservation_from: unknown; reservation_to: unknown;
      }[];
    const intervals: ProtectedSpan[] = [];
    for (const group of groups) {
      intervals.push({ ...span(group.used_from, group.used_to), id: group.id, reason: 'stage-a-use' });
      if ((group.status === 'started' || group.outcome === 'historical-criteria-cleared') &&
          (group.reservation_from !== null || group.reservation_to !== null)) {
        intervals.push({ ...span(group.reservation_from, group.reservation_to), id: group.id, reason: 'active-confirmation-reservation' });
      }
    }
    if (registry.schema === 'v2') {
      const holdouts = registry.db.query('SELECT id,window_start,window_end FROM holdout_registrations ORDER BY seq').all() as {
        id: string; window_start: string; window_end: string;
      }[];
      for (const row of holdouts) intervals.push({ ...span(utcInstant(row.window_start), utcInstant(row.window_end)), id: row.id, reason: 'prospective-holdout' });
    }
    return intervals;
  })();
}

function merged(spans: Span[]) {
  const rows = [...spans].sort((a, b) => a.fromMs - b.fromMs || a.toMs - b.toMs);
  const result: Span[] = [];
  for (const row of rows) {
    const last = result.at(-1);
    if (last && row.fromMs <= last.toMs) last.toMs = Math.max(last.toMs, row.toMs);
    else result.push({ ...row });
  }
  return result;
}

function available(intervals: Span[], blocked: Span[]) {
  const output: Span[] = [];
  for (const { fromMs, toMs } of intervals) {
    let from = fromMs;
    for (const exclusion of blocked) {
      if (exclusion.toMs <= from) continue;
      if (exclusion.fromMs >= toMs) break;
      if (exclusion.fromMs > from) output.push({ fromMs: from, toMs: exclusion.fromMs });
      from = Math.max(from, exclusion.toMs);
    }
    if (from < toMs) output.push({ fromMs: from, toMs });
  }
  return output;
}

function describe(w: Span) {
  return { from: date(w.fromMs), toExclusive: date(w.toMs), days: (w.toMs - w.fromMs) / DAY };
}

export function planBtcResearchCalendar(input: {
  asOfUtc: string; developmentDays: number; protected: ProtectedSpan[]; lanes: ArchiveLane[]; futureFreeFrom: string;
}) {
  const { developmentDays } = input;
  validateStageAWindow({ fromMs: 0, toMs: developmentDays * DAY });
  const duration = developmentDays * DAY;
  const asOf = utcInstant(input.asOfUtc), historicalEnd = endOfPriorDay(asOf), futureFrom = utcDate(input.futureFreeFrom);
  // Any protected portion of a day makes that entire UTC day unavailable for a Stage A window.
  const blocked = merged(input.protected.map(item => span(endOfPriorDay(item.fromMs), dayAtOrAfter(item.toMs))));
  const lanes = input.lanes.map(lane => {
    const dated = merged(lane.spans.map(item => span(item.fromMs, item.toMs))).map(valid => {
      return { fromMs: dayAtOrAfter(valid.fromMs), toMs: Math.min(historicalEnd, endOfPriorDay(valid.toMs)) };
    }).filter(row => row.fromMs < row.toMs);
    const unused = available(dated, blocked);
    return { name: lane.name, evidence: lane.evidence, longestUnusedDays: Math.max(0, ...unused.map(row => (row.toMs - row.fromMs) / DAY)),
      unused: unused.map(describe), dateFits: unused.filter(w => w.toMs - w.fromMs >= duration).map(w => ({
        earliest: describe({ fromMs: w.fromMs, toMs: w.fromMs + duration }),
        latest: describe({ fromMs: w.toMs - duration, toMs: w.toMs }),
      })) };
  });
  let start = futureFrom;
  for (const w of blocked) {
    if (w.toMs <= start) continue;
    if (start + duration <= w.fromMs) break;
    start = w.toMs;
  }
  const projected = span(start, start + duration);
  return { schema: 'algory-btc-research-calendar-v1', asOfUtc: input.asOfUtc, developmentDays, registryProtections: input.protected, lanes,
    futureFreeArchiveScenario: { assumesCalendarCoverageContinues: true, ...describe(projected),
      remainingCalendarDays: Math.max(0, (projected.toMs - historicalEnd) / DAY) },
    authority: { admission: false, continuousDepthQualified: false, settlementVerified: false, ordersAuthorized: false } };
}
