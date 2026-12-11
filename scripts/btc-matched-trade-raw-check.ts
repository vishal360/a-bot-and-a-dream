import { writeFlushedFile } from '../src/backup-verification';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { collectTradeContinuity, verifyTradeContinuity } from './btc-trade-continuity';
import { readPinnedIocArtifact } from './lighter-ioc-audit-math';

const DAYS = ['2026-06-01', '2026-07-01', '2026-08-01'] as const;
const DAY_US = 86_400_000_000;
const STEP_US = 300_000_000;
type Opportunity = {
  timeUs: number; priceOpportunity: boolean | null; filteredOpportunity: boolean | null;
  costProxies: { delayMs: number; worstLegCostMilliBps: number | null }[];
  tradeFlow: { status: string; buyAtoms: string | null; sellAtoms: string | null; timelyCorroboratedTrades: number };
};

export function selectTradeRawChecks(days: Record<string, { decisions: Opportunity[] }>) {
  return DAYS.flatMap(date => {
    const start = Date.parse(`${date}T00:00:00.000Z`) * 1000;
    const rows = days[date]?.decisions;
    if (!Array.isArray(rows) || rows.length !== DAY_US / STEP_US - 1 ||
        rows.some((row, index) => row.timeUs !== start + (index + 1) * STEP_US)) {
      throw new Error('Matched-study day differs from the fixed decision grid');
    }
    return [true, false].map(kept => {
      const selected = rows.find(row => row.priceOpportunity === true && row.filteredOpportunity === kept &&
        row.costProxies.some(probe => probe.delayMs === 700 && typeof probe.worstLegCostMilliBps === 'number' &&
          probe.worstLegCostMilliBps <= 5000));
      const flow = selected?.tradeFlow;
      if (!selected || flow?.status !== 'observed' || !/^\d+$/.test(flow.buyAtoms ?? '') ||
          !/^\d+$/.test(flow.sellAtoms ?? '') || !Number.isSafeInteger(flow.timelyCorroboratedTrades) ||
          flow.timelyCorroboratedTrades <= 0 || (BigInt(flow.buyAtoms!) > BigInt(flow.sellAtoms!)) !== kept) {
        throw new Error('Missing or inconsistent kept or removed trade-flow control');
      }
      return { date, offset: (selected.timeUs - start) / 60_000_000 - 1, minutes: 1,
        decisionMs: selected.timeUs / 1000, kept, normalized: flow };
    }).sort((a, b) => a.offset - b.offset);
  });
}

function plan(path: string, pin: string) {
  const parsed = strictJsonParse(readPinnedIocArtifact(path, pin, 2 * 1024 * 1024)) as {
    schema?: string; marketId?: number; authority?: { strategyScored?: boolean; developmentOnly?: boolean };
    days: Record<string, { decisions: Opportunity[] }>;
  } | null;
  if (parsed?.schema !== 'algory-lighter-btc-trade-depth-opportunities-v1' || parsed.marketId !== 1 ||
      parsed.authority?.developmentOnly !== true || parsed.authority.strategyScored !== false || !parsed.days) {
    throw new Error('Expected the pinned unscored trade-flow study');
  }
  return selectTradeRawChecks(parsed.days);
}

if (import.meta.main) {
  const [command, path, reportPath, reportPin, manifestPin, output, ...extra] = Bun.argv.slice(2);
  try {
    if (!path || !reportPath || !reportPin || extra.length) throw new Error('Supply the matched-study path and pin');
    const checks = plan(reportPath, reportPin);
    const windows = checks.map(({ date, offset, minutes }) => ({ date, offset, minutes }));
    const root = assertSafePath(path);
    if (command === 'collect' && !manifestPin) console.log(JSON.stringify(await collectTradeContinuity(root, windows)));
    else if (command === 'verify' && manifestPin && output) {
      const report = verifyTradeContinuity(root, manifestPin, windows, { stepMinutes: 1, allowLegacyNullLiquidations: true });
      const decisions = report.decisions.map((raw, index) => {
        const { decisionMs, normalized, kept } = checks[index];
        if (raw.decisionMs !== decisionMs) throw new Error('Raw decision grid differs from the matched study');
        const countsMatch = raw.ordinaryTrades === normalized.timelyCorroboratedTrades;
        const volumesMatch = raw.buyAtoms === normalized.buyAtoms && raw.sellAtoms === normalized.sellAtoms;
        const decisionMatches = raw.buyAtoms === null || raw.sellAtoms === null ? false :
          (BigInt(raw.buyAtoms) > BigInt(raw.sellAtoms)) === kept;
        return { ...raw, keptOnNormalizedTape: kept, countsMatch, volumesMatch, decisionMatches };
      });
      const bytes = Buffer.from(`${JSON.stringify({ ...report, schema: 'algory-lighter-btc-matched-raw-check-v1',
        matchedStudySha256: reportPin, allowsLegacyNullLiquidations: true, decisions }, null, 2)}\n`);
      writeFlushedFile(assertSafePath(output), bytes);
      console.log(JSON.stringify({ reportSha256: sha256Hex(bytes), controls: decisions.length,
        exact: decisions.filter(row => row.countsMatch && row.volumesMatch && row.decisionMatches).length }));
    } else throw new Error('Usage: btc-matched-trade-raw-check.ts collect NEW_DIR STUDY STUDY_SHA256 | verify DIR STUDY STUDY_SHA256 MANIFEST_SHA256 NEW_REPORT');
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
