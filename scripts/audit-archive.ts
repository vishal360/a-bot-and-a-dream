/** Read-only BTC archive and strategy-eligibility audit (docs/BTC_ROADMAP.md, P0a).
 *
 *  Usage:
 *    bun run scripts/audit-archive.ts [--archive data/archive] [--market BTC] [--out <report.json>]
 *
 *  Reads <archive>/index.jsonl and each indexed capture at its canonical in-root path,
 *  one at a time. No network, no terminal database, no strategy evaluation, no P&L and
 *  no writes inside the archive. Without --out, the deterministic JSON report goes to
 *  stdout and the summary to stderr. With --out, the report is written to a NEW file
 *  outside the archive and the summary goes to stdout. Exit 0 = report produced,
 *  2 = input/usage error (for example a missing index or unsupported market symbol). */
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { AuditInputError, assertOutsideRoot, auditArchive, canonicalJson, summarize } from '../src/archive-audit';
import { StrategyRegistry } from '../src/strategies/registry';
import { builtinStrategies } from '../src/strategies/builtin';
import { researchStrategies } from '../src/strategies/research';

const usage = 'Usage: bun run scripts/audit-archive.ts [--archive data/archive] [--market BTC] [--out <report.json outside the archive>]';
function main(argv: string[]): number {
  const options: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    if (!['--archive', '--market', '--out'].includes(key) || value === undefined || value.startsWith('--') || options[key]) { console.error(usage); return 2; }
    options[key] = value;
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
    const report = auditArchive({ root, market: options['--market'] ?? 'BTC', registry });
    const json = canonicalJson(report, 2) + '\n';
    if (out) {
      writeFileSync(out, json, { flag: 'wx' });
      console.log(summarize(report));
    } else {
      process.stdout.write(json);
      console.error(summarize(report));
    }
    return 0;
  } catch (error) {
    if (error instanceof AuditInputError) { console.error(`audit-archive: ${error.message}`); return 2; }
    throw error;
  }
}
process.exitCode = main(process.argv.slice(2));
