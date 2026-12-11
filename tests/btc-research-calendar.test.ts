import { expect, test } from 'bun:test';
import { planBtcResearchCalendar, readProtectedBtcCalendar, utcDate } from '../src/btc-research-calendar';
import { engineIdentity, ResearchTrials } from '../src/research-trials';

const day = 86_400_000;
const t = utcDate;

test('calendar keeps exact half-open UTC boundaries and separates catalogues from available archive bytes', () => {
  const report = planBtcResearchCalendar({
    asOfUtc: '2026-12-05T08:40:00.000Z', developmentDays: 90, futureFreeFrom: '2026-11-01',
    protected: [{ fromMs: t('2026-08-30'), toMs: t('2026-11-28'), id: 'spent', reason: 'stage-a-use' }],
    lanes: [
      { name: 'archive', evidence: 'local-archive-inventory', spans: [
        { fromMs: t('2026-11-29'), toMs: t('2026-11-29') + day / 2 },
        { fromMs: t('2026-11-29') + day / 2, toMs: t('2026-12-02') },
      ] },
      { name: 'catalogue', evidence: 'date-catalogue-only', spans: [{ fromMs: t('2026-04-17'), toMs: t('2026-12-08') }] },
    ],
  });
  expect(report.lanes[0]).toMatchObject({ longestUnusedDays: 3, dateFits: [] });
  expect(report.lanes[1].dateFits).toEqual([{
    earliest: { from: '2026-04-17', toExclusive: '2026-07-16', days: 90 },
    latest: { from: '2026-06-01', toExclusive: '2026-08-30', days: 90 },
  }]);
  expect(report.futureFreeArchiveScenario).toMatchObject({ from: '2026-11-28', toExclusive: '2027-02-26', remainingCalendarDays: 83 });
  expect(report.authority.admission).toBe(false);
});

test('a partial protected day and an unobserved tail cannot enter a fitted window', () => {
  const request = {
    asOfUtc: '2026-12-05T08:40:00.000Z', developmentDays: 90, futureFreeFrom: '2026-12-05',
    protected: [{ fromMs: t('2026-12-05') + 1, toMs: t('2026-12-06') + 1, id: 'p', reason: 'prospective-holdout' as const }],
    lanes: [{ name: 'local', evidence: 'local-archive-inventory' as const, spans: [{ fromMs: t('2026-12-04') + 1, toMs: t('2026-12-06') }] }],
  };
  const result = planBtcResearchCalendar(request);
  expect(result.lanes[0].unused).toEqual([]);
  expect(result.futureFreeArchiveScenario.from).toBe('2026-12-07');
  expect(() => planBtcResearchCalendar({ ...request, developmentDays: 89 })).toThrow('90–1827');
  expect(() => utcDate('2026-02-29')).toThrow('Invalid UTC date');
});

test('calendar reads real Stage A admissions and surfaces only active confirmation reservations', () => {
  const registry = new ResearchTrials(':memory:');
  try {
    const entry = 'scripts/btc-stage-a.ts';
    const reservation = Math.ceil(Date.now() / day) * day + day;
    const group = registry.admitBtcStageA({
      entry, lane: 'history-walkforward', engine: engineIdentity(process.cwd(), [entry, 'research/btc_trial_statistics.py']),
      inputs: [{ role: 'stage-a-plan', ref: 'plan.json', sha256: 'a'.repeat(64) }],
      candidates: [{ strategyId: 'btc-hourly-trend-breadth-v1', params: {}, artifactHash: 'b'.repeat(64) }],
      config: { confirmationReservation: { fromMs: reservation, toMs: reservation + day } },
      inputDigest: 'c'.repeat(64), membership: { mode: 'enumerated' },
    }, { market: 'lighter-btc-1', fromMs: t('2026-06-01'), toMs: t('2026-08-30'), phase: 'development' });
    expect(readProtectedBtcCalendar(registry).map(row => row.reason)).toEqual(['stage-a-use', 'active-confirmation-reservation']);
    registry.finish(group.id, { status: 'completed', outcome: 'parked', resultRef: 'development-report.json', resultSha256: 'd'.repeat(64) });
    expect(readProtectedBtcCalendar(registry)).toEqual([{ fromMs: t('2026-06-01'), toMs: t('2026-08-30'), id: group.id, reason: 'stage-a-use' }]);
  } finally { registry.close(); }
});
