// Offline P2 BTC paper-versus-research execution parity tool. No network, secrets, venue
// actions or operator database. Output is evidence only, never a release/acceptance pass.
//
//   bun run scripts/paper-parity.ts [fixture] [--profile research|persistent-liquidity] [--paper-fee-bps N] [--restart] [--format json|text]
//   bun run scripts/paper-parity.ts compare <expected.json> <observed.json> [--format json|text]
//   bun run scripts/paper-parity.ts expected [--profile research|persistent-liquidity]
//
// Exit codes: 0 exact-match, 3 explained-divergence, 2 inconclusive, 1 fail, 64 usage/input error.
import { resolve } from 'node:path';
import { lstatSync } from 'node:fs';
import { assertSafePath } from '../src/path-safety';
import { compareParity, ParityInputError, type ParityReport, type ParityStatus } from '../src/paper-parity';
import { BTC_EXPECTATIONS, runBtcPaperParityFixture, type BtcProfile } from '../src/paper-parity-fixture';

export const EXIT: Record<ParityStatus, number> = { 'exact-match': 0, 'explained-divergence': 3, inconclusive: 2, fail: 1 };
const USAGE = 'Usage: bun run scripts/paper-parity.ts [fixture|compare <expected.json> <observed.json>|expected] [--profile research|persistent-liquidity] [--paper-fee-bps N] [--restart (fixture only)] [--format json|text]';
const MAX_TRACE_BYTES = 8 * 1024 * 1024;

export function summarize(report: ParityReport) {
  const lines = [`status: ${report.status} (parityPass=${report.parityPass}; release eligible=false; acceptance pass=false)`,
    `facts: ${report.counts.comparedFacts} compared, ${report.counts.equal} equal, ${report.counts.explained} explained, ${report.counts.unexplained} unexplained, ${report.counts.unknown} unknown`];
  const f = report.firstDivergence;
  lines.push(f ? `first divergence: #${f.seq} ${f.classification} ${f.key} ${f.fact}: expected ${JSON.stringify(f.expected)} observed ${JSON.stringify(f.observed)}` : 'first divergence: none');
  for (const p of report.policies) lines.push(`policy ${p.id} (${p.policy}): ${p.status} - ${p.reason}`);
  for (const d of report.divergences) lines.push(`  #${d.seq} [${d.resolution}] ${d.category} ${d.key} ${d.fact}: ${JSON.stringify(d.expected)} -> ${JSON.stringify(d.observed)}${d.policyId ? ` (${d.policyId})` : ''}`);
  lines.push(report.release.note);
  return lines.join('\n');
}
async function readTrace(path: string) {
  const full = assertSafePath(resolve(path));
  if (!lstatSync(full).isFile()) throw new ParityInputError(`${path}: regular file required`);
  const file = Bun.file(full);
  if (file.size > MAX_TRACE_BYTES) throw new ParityInputError(`${path}: trace exceeds 8 MiB`);
  try { return JSON.parse(await file.text()); } catch { throw new ParityInputError(`${path}: invalid JSON`); }
}

export async function main(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  if (argv.length === 1 && argv[0] === '--help') return { code: 0, stdout: USAGE, stderr: '' };
  const positional: string[] = [], flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--restart' && !flags.has(a)) flags.set(a, 'true');
    else if (a.startsWith('--')) {
      if (!['--profile', '--paper-fee-bps', '--format'].includes(a) || argv[i + 1] === undefined || argv[i + 1].startsWith('--') || flags.has(a)) return { code: 64, stdout: '', stderr: USAGE };
      flags.set(a, argv[++i]);
    } else positional.push(a);
  }
  const command = positional.shift() ?? 'fixture', format = flags.get('--format') ?? 'json';
  const profile = (flags.get('--profile') ?? 'research') as BtcProfile;
  if (!['json', 'text'].includes(format) || !Object.hasOwn(BTC_EXPECTATIONS, profile)) return { code: 64, stdout: '', stderr: USAGE };
  if (flags.has('--restart') && command !== 'fixture') return { code: 64, stdout: '', stderr: USAGE };
  try {
    if (command === 'expected' && !positional.length && !flags.has('--paper-fee-bps')) return { code: 0, stdout: JSON.stringify(BTC_EXPECTATIONS[profile](), null, 2), stderr: '' };
    if (command === 'compare' && positional.length === 2 && !flags.has('--profile') && !flags.has('--paper-fee-bps')) {
      const report = compareParity(await readTrace(positional[0]), await readTrace(positional[1]));
      return { code: EXIT[report.status], stdout: format === 'json' ? JSON.stringify(report, null, 2) : summarize(report), stderr: '' };
    }
    if (command === 'fixture' && !positional.length) {
      const fee = flags.get('--paper-fee-bps');
      if (fee !== undefined && !/^\d{1,3}(?:\.\d{1,2})?$/.test(fee)) return { code: 64, stdout: '', stderr: USAGE };
      const run = await runBtcPaperParityFixture({ profile, paperFeeBps: fee === undefined ? undefined : Number(fee), restart: flags.has('--restart') });
      return { code: EXIT[run.report.status], stdout: format === 'json' ? JSON.stringify(run, null, 2) : `${summarize(run.report)}\nobserved: ${run.engine.observed}\nobserved trace sha256 ${run.observedDigest}; expected trace sha256 ${run.expectedDigest}`, stderr: '' };
    }
    return { code: 64, stdout: '', stderr: USAGE };
  } catch (error) {
    return { code: 64, stdout: '', stderr: `${error instanceof ParityInputError ? 'Invalid trace' : 'Error'}: ${(error as Error).message}` };
  }
}

if (import.meta.main) {
  const result = await main(process.argv.slice(2));
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.error(result.stderr);
  process.exitCode = result.code;
}
