/** Read-only BTC archive and strategy-eligibility audit (docs/BTC_ROADMAP.md, P0a).
 *
 *  Usage:
 *    bun run scripts/audit-archive.ts [--archive data/archive] [--market BTC] [--out <report.json>] [--require-contiguous-hours N]
 *
 *  Reads <archive>/index.jsonl and each indexed capture at its canonical in-root path,
 *  one at a time. No network, no terminal database, no strategy evaluation, no P&L and
 *  no writes inside the archive. Without --out, the deterministic JSON report goes to
 *  stdout and the summary to stderr. With --out, the report is written to a NEW file
 *  outside the archive and the summary goes to stdout. Exit 0 = report produced and
 *  any requested coverage check passed, 1 = coverage check failed, 2 = input/usage error. */
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { AuditInputError, assertOutsideRoot, auditArchive, canonicalJson, summarize } from '../src/archive-audit';
import { StrategyRegistry } from '../src/strategies/registry';
import { builtinStrategies } from '../src/strategies/builtin';
import { researchStrategies } from '../src/strategies/research';

const usage = 'Usage: bun run scripts/audit-archive.ts [--archive data/archive] [--market BTC] [--out <report.json outside the archive>] [--require-contiguous-hours N]';
function main(argv: string[]): number {
  const options: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    if (!['--archive', '--market', '--out', '--require-contiguous-hours'].includes(key) || value === undefined || value.startsWith('--') || Object.hasOwn(options, key)) { console.error(usage); return 2; }
    options[key] = value;
  }
  const market = options['--market'] ?? 'BTC';
  const requiredHours = options['--require-contiguous-hours'];
  if (requiredHours !== undefined && (market !== 'BTC' || !/^[1-9]\d{0,2}$/.test(requiredHours) || Number(requiredHours) > 744)) {
    console.error('--require-contiguous-hours accepts 1–744 complete UTC hours for BTC market 1');
    return 2;
  }
  const root = resolve(options['--archive'] ?? 'data/archive');
  const registry = new StrategyRegistry();
  for (const strategy of [...builtinStrategies, ...researchStrategies]) registry.register(strategy);
  try {
    const out = options['--out'] ? resolve(options['--out']) : null;
    if (out) {
      assertOutsideRoot(out, root);
      if (existsSync(out)) throw new AuditInputError('Report destination already exists; choose a new file');
      if (!existsSync(dirname(out)) || !statSync(dirname(out)).isDirectory()) throw new AuditInputError('Report destination directory does not exist');
      assertSafePath(out);
    }
    const report = auditArchive({ root, market, registry });
    const json = canonicalJson(report, 2) + '\n';
    if (out) {
      writeFileSync(out, json, { flag: 'wx' });
      console.log(summarize(report));
    } else {
      process.stdout.write(json);
      console.error(summarize(report));
    }
    if (requiredHours === undefined) return 0;
    // The report was built in-process by auditArchive. Only this metric enters the CLI decision.
    const marketCoverage = report.coverage as { identity: string; bars: { '1h': { longestWithinOneRunBookAndStats: { qualified: number } } } }[];
    const coverage = marketCoverage.length === 1 ? marketCoverage[0] : null;
    const hours = coverage?.identity.startsWith('BTC:1:') ? coverage.bars['1h'].longestWithinOneRunBookAndStats.qualified : 0;
    const passed = hours >= Number(requiredHours);
    console.error(`BTC archive continuity ${passed ? 'PASS' : 'FAIL'} · ${hours}/${requiredHours} complete UTC hours in one locally verified run · public book and stats only`);
    return passed ? 0 : 1;
  } catch (error) {
    if (error instanceof AuditInputError) { console.error(`audit-archive: ${error.message}`); return 2; }
    throw error;
  }
}
process.exitCode = main(process.argv.slice(2));
