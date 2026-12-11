/** Explain unused Stage A dates using the read-only registry and independently retained source inventories. */
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { planBtcResearchCalendar, readProtectedBtcCalendar, utcDate } from '../src/btc-research-calendar';
import { isIso, strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { ResearchTrials, sha256Hex, trialsPath } from '../src/research-trials';

const DAY = 86_400_000, HOUR = DAY / 24;
const SHAPE = /^[a-f0-9]{64}$/;

function read(path: string, pin: string) {
  const safe = assertSafePath(resolve(path)), stat = lstatSync(safe);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 1024 * 1024 || !SHAPE.test(pin)) throw new Error('Invalid calendar source artifact');
  const bytes = readFileSync(safe);
  if (bytes.length !== stat.size || sha256Hex(bytes) !== pin) throw new Error('Pinned calendar source bytes differ');
  return strictJsonParse(bytes);
}

function firstOfMonth(from: number, to: number) {
  const start = new Date(from), result: { fromMs: number; toMs: number }[] = [];
  start.setUTCDate(1);
  start.setUTCHours(0, 0, 0, 0);
  while (start.getTime() < to) {
    const next = start.getTime();
    if (next >= from && next + DAY <= to) result.push({ fromMs: next, toMs: next + DAY });
    start.setUTCMonth(start.getUTCMonth() + 1);
  }
  return result;
}

const usage = 'Usage: bun scripts/plan-btc-research-calendar.ts <as-of-utc> <development-days> <catalogue.json> <catalogue-sha256> <local-inventory.json> <inventory-sha256> <free-clock-observed-from> [<additional-inventory.json> <sha256> ...]';
let registry: ResearchTrials | undefined;
try {
  const [asOfUtc, days, catalogueFile, cataloguePin, inventoryFile, inventoryPin, futureFreeFrom, ...extra] = Bun.argv.slice(2);
  if (asOfUtc === '--help' && !days) console.log(usage);
  else {
    if (!asOfUtc || !days || !/^\d{2,4}$/.test(days) || !catalogueFile || !cataloguePin || !inventoryFile ||
        !inventoryPin || !futureFreeFrom || extra.length % 2 || !isIso(asOfUtc)) throw new Error(usage);
    const catalogue = read(catalogueFile, cataloguePin) as { id: string; enabled: boolean; datasets: {
      exportedFrom: string; exportedUntil: string;
      symbols: { id: string; type: string; dataTypes: string[]; availableSince: string; availableTo: string }[];
    } };
    const symbols = catalogue.datasets?.symbols?.filter(row => row.id === '1') ?? [];
    const market = symbols[0];
    if (catalogue.id !== 'lighter' || catalogue.enabled !== true || symbols.length !== 1 || market.type !== 'perpetual' ||
        !market.dataTypes.includes('incremental_book_L2')) throw new Error('Expected the Lighter BTC market 1 depth catalogue');
    const fromMs = Math.max(Date.parse(catalogue.datasets.exportedFrom), Date.parse(market.availableSince));
    const toMs = Math.min(Date.parse(catalogue.datasets.exportedUntil), Date.parse(market.availableTo));
    if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs >= toMs) throw new Error('Catalogue dates are incomplete');
    const inputFiles = [inventoryFile, ...extra.filter((_, i) => i % 2 === 0)];
    const inputPins = [inventoryPin, ...extra.filter((_, i) => i % 2 === 1)];
    const times = new Map<number, string>();
    const local = inputFiles.flatMap((file, index) => {
      const inventory = read(file, inputPins[index]) as {
        schema: string; market: number; hours: { date: string; hour: number; status: string; sha256?: string }[];
      };
      if (inventory.schema !== 'algory-lighter-free-depth-range-v1' || inventory.market !== 1 || !Array.isArray(inventory.hours) ||
          !inventory.hours.length || inventory.hours.length > 744) throw new Error('Expected the local Lighter BTC archive inventory');
      return inventory.hours.flatMap(row => {
        if (!Number.isInteger(row.hour) || row.hour < 0 || row.hour > 23 || !['available', 'unavailable'].includes(row.status) ||
            (row.status === 'available' && !SHAPE.test(row.sha256 ?? ''))) throw new Error('Invalid archive inventory hour');
        const start = utcDate(row.date) + row.hour * HOUR;
        const identity = row.sha256 ?? 'unavailable';
        const prior = times.get(start);
        if (prior !== undefined && prior !== identity) throw new Error('Conflicting archive inventory hours');
        times.set(start, identity);
        return row.status === 'available' && prior === undefined ? [{ fromMs: start, toMs: start + HOUR }] : [];
      });
    });
    const currentUtcDay = Math.floor(Date.parse(asOfUtc) / DAY) * DAY;
    registry = new ResearchTrials(assertSafePath(trialsPath(process.cwd())), { readonly: true });
    const plan = planBtcResearchCalendar({
      asOfUtc, developmentDays: Number(days), protected: readProtectedBtcCalendar(registry), futureFreeFrom,
      lanes: [
        { name: 'Local free Lighter Parquet inventory', spans: local, evidence: 'local-archive-inventory' },
        { name: 'Tardis key-free monthly samples', spans: firstOfMonth(fromMs, toMs), evidence: 'public-sample-calendar' },
        { name: 'Tardis full L2 catalogue with archive access', spans: [{ fromMs, toMs }], evidence: 'date-catalogue-only' },
        { name: '0xArchive documented free rolling 30-day calendar', spans: [{ fromMs: currentUtcDay - 30 * DAY, toMs: currentUtcDay }],
          evidence: 'date-catalogue-only' },
      ],
    });
    console.log(JSON.stringify({ ...plan, inputs: { catalogueSha256: cataloguePin, localInventorySha256s: inputPins } }, null, 2));
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
finally { registry?.close(); }
