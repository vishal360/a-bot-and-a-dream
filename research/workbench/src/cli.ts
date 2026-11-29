/** Agent Workbench CLI (docs/AGENT_WORKBENCH.md). Synthetic fixture only.
 *
 *    bun run src/cli.ts catalog
 *    bun run src/cli.ts doctor
 *    bun run src/cli.ts init    (--workspace <name> | --lab-dir <new-path>)
 *    bun run src/cli.ts run     (--workspace <name> | --lab-dir <path>) --run <name> --hypothesis <catalog-name> [--seed N] [--bars N] [--ref id=sha256]...
 *    bun run src/cli.ts resume  (--workspace <name> | --lab-dir <path>) --run <name>
 *    bun run src/cli.ts inspect (--workspace <name> | --lab-dir <path>) [--run <name>]
 *
 *  Every command prints one JSON document. Exit 0 = success, 1 = refused/failed/incomplete, 2 = usage.
 *  Workspaces live under data/lab/<name> or a new --lab-dir; the operator registry
 *  (data/research-trials.sqlite, ALGORY_RESEARCH_TRIALS_DB) is never opened. */
import { HYPOTHESIS_CATALOG, HYPOTHESIS_LIMITS, buildHypothesis, parseReference } from './hypothesis';
import { NAME, Workspace, initWorkspace, workspaceDir } from './workspace';
import { betterSqliteNative, disableTracing, versionReport } from './checkpointer';
import { reportFor, runWorkbench } from './workflow';

disableTracing();
const USAGE = 'Usage: bun run src/cli.ts catalog | doctor | init | run | resume | inspect (see docs/AGENT_WORKBENCH.md)';
class Usage extends Error {}
const print = (value: unknown) => console.log(JSON.stringify(value, null, 1));

export function parseArgs(argv: string[]) {
  const [command, ...rest] = argv;
  const flags = new Map<string, string>(), refs: string[] = [];
  const allowed = new Set(['workspace', 'lab-dir', 'run', 'hypothesis', 'seed', 'bars', 'ref']);
  if (rest.length > 40) throw new Usage('Too many arguments');
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i]?.startsWith('--') ? rest[i].slice(2) : '', value = rest[i + 1];
    if (!allowed.has(key) || value === undefined || value.startsWith('--')) throw new Usage(`Unknown or incomplete argument ${JSON.stringify(rest[i]).slice(0, 40)}`);
    if (key === 'ref') { refs.push(value); continue; }
    if (flags.has(key)) throw new Usage(`Duplicate --${key}`);
    flags.set(key, value);
  }
  const integer = (key: string) => {
    const v = flags.get(key);
    if (v === undefined) return undefined;
    if (!/^\d{1,10}$/.test(v)) throw new Usage(`--${key} must be a non-negative integer`);
    return Number(v);
  };
  return { command, flags, refs, integer };
}

async function main(argv: string[]): Promise<number> {
  const { command, flags, refs, integer } = parseArgs(argv);
  const only = (...keys: string[]) => { for (const k of flags.keys()) if (!keys.includes(k)) throw new Usage(`--${k} is not valid for ${command}`); if (refs.length && !keys.includes('ref')) throw new Usage(`--ref is not valid for ${command}`); };
  const location = () => { try { return workspaceDir({ workspace: flags.get('workspace'), labDir: flags.get('lab-dir') }); } catch (e) { throw new Usage((e as Error).message); } };
  const runName = () => { const r = flags.get('run'); if (!r || !NAME.test(r)) throw new Usage('--run <name> matching ^[a-z0-9][a-z0-9-]{0,47}$ is required'); return r; };
  if (!command || command === '--help' || command === 'help') { console.log(USAGE); return command ? 0 : 2; }
  if (command === 'catalog') {
    only();
    print({ synthetic: true, limits: HYPOTHESIS_LIMITS, hypotheses: Object.entries(HYPOTHESIS_CATALOG).map(([name, e]) => ({ name, statement: e.statement, rule: e.rule })) });
    return 0;
  }
  if (command === 'doctor') {
    only();
    const versions = versionReport();
    const ok = Object.values(versions).every(v => v.ok);
    print({ ok, bun: Bun.version, platform: process.platform, versions, betterSqlite3: { ...betterSqliteNative(), required: false, note: 'SqliteSaver runs on bun:sqlite; the native addon is never loaded or built.' } });
    return ok ? 0 : 1;
  }
  if (command === 'init') {
    only('workspace', 'lab-dir');
    const dir = location();
    print({ initialized: true, dir, sentinel: initWorkspace(dir) });
    return 0;
  }
  if (command === 'run' || command === 'resume' || command === 'inspect') {
    if (command === 'run') only('workspace', 'lab-dir', 'run', 'hypothesis', 'seed', 'bars', 'ref');
    else only('workspace', 'lab-dir', 'run');
    const ws = Workspace.open(location(), { readonly: command === 'inspect' });
    try {
      if (command === 'inspect') {
        const name = flags.get('run');
        if (name !== undefined) { print(reportFor(ws, runName())); return 0; }
        print({ workspace: { dir: ws.dir, id: ws.id }, synthetic: true, runs: ws.runs().map(r => reportFor(ws, r.name)) });
        return 0;
      }
      const name = runName();
      let hypothesis;
      if (command === 'run') {
        const h = flags.get('hypothesis');
        if (!h) throw new Usage('--hypothesis <catalog-name> is required; see `catalog`');
        hypothesis = buildHypothesis({ name: h, seed: integer('seed'), bars: integer('bars'), references: refs.map(parseReference) });
      }
      const report = await runWorkbench(ws, name, { hypothesis });
      print(report);
      return report.status === 'completed' ? 0 : 1;
    } finally { ws.close(); }
  }
  throw new Usage(`Unknown command ${JSON.stringify(command).slice(0, 40)}`);
}

if (import.meta.main) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) {
    const usage = error instanceof Usage;
    print({ ok: false, refused: true, error: (error as Error).message.slice(0, 500), synthetic: true, approval: false });
    if (usage) console.error(USAGE);
    process.exitCode = usage ? 2 : 1;
  }
}
