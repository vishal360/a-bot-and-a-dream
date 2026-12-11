/** Inspect and reconcile the shared research trials registry (docs/RESEARCH_TRIALS.md).
 *  Never scores, never opens data/terminal.sqlite for writing, never creates it.
 *
 *  Usage:
 *    bun run scripts/research-trials.ts summary [--limit 20]
 *    bun run scripts/research-trials.ts list [--lane history-walkforward] [--status started] [--limit 50]
 *    bun run scripts/research-trials.ts show <trial-id>
 *    bun run scripts/research-trials.ts export [--out <new-file.json>] [--limit 200]   (stdout by default;
 *        --out only creates a NEW file: existing files, symlinks/junctions and aliased ancestors are refused)
 *    bun run scripts/research-trials.ts reconcile [--dry-run] [--include-research-lab]
 *    bun run scripts/research-trials.ts migrate --backup <new-file.sqlite> --confirm MIGRATE-V2
 *        (explicit one-way exact v1 -> v2; stop the server and graders first)
 *  Options: --db <registry.sqlite> (default $ALGORY_RESEARCH_TRIALS_DB or data/research-trials.sqlite)
 *           --research-db <terminal.sqlite> (read-only; default data/terminal.sqlite when present)
 */
import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hostname } from 'node:os';
import { ResearchTrials, exportGroup, processAlive, trialsPath, type TrialGroup } from '../src/research-trials';
import { assertSafePath } from '../src/path-safety';

const root = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const command = args[0] ?? 'summary';
const arg = (name: string): string | null => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : null; };
const limit = Math.trunc(Number(arg('limit') ?? (command === 'export' ? 200 : command === 'list' ? 50 : 20)));
if (!Number.isFinite(limit) || limit < 1) throw new Error('Invalid --limit');
const dbPath = arg('db') ? resolve(arg('db')!) : trialsPath(root);

function open(readonly: boolean): ResearchTrials | null {
  if (!existsSync(dbPath)) return null;
  return new ResearchTrials(dbPath, { readonly });
}

/** Historical work this registry did not see, counted but never given trial IDs. */
function unregistered(trials: ResearchTrials | null) {
  const refs = new Set<string>(), attempts = new Set<string>();
  if (trials) for (const row of trials.db.query('SELECT terminal, external_ref FROM trial_groups').all() as { terminal: string | null; external_ref: string | null }[]) {
    const ref = row.terminal ? JSON.parse(row.terminal).resultRef : undefined;
    if (typeof ref === 'string') refs.add(ref);
    const attemptId = row.external_ref ? JSON.parse(row.external_ref).attemptId : undefined;
    if (typeof attemptId === 'string') attempts.add(attemptId);
  }
  const out: Record<string, unknown> = { note: 'Counts of local artifacts not linked to any registry trial (pre-registry history or uncovered paths). No retroactive trial IDs are assigned.' };
  const researchDb = resolve(arg('research-db') ?? join(root, 'data', 'terminal.sqlite'));
  if (existsSync(researchDb)) {
    let db: Database | null = null;
    try {
      db = new Database(researchDb, { readonly: true });
      const tables = new Set((db.query("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(t => t.name));
      if (tables.has('research_attempts')) {
        const byKind: Record<string, number> = {};
        for (const { payload } of db.query('SELECT payload FROM research_attempts').all() as { payload: string }[]) {
          const a = JSON.parse(payload);
          if (!attempts.has(a.id)) byKind[a.kind] = (byKind[a.kind] ?? 0) + 1;
        }
        out.researchLabAttempts = byKind;
      }
      if (tables.has('runs')) out.savedRuns = (db.query('SELECT id FROM runs').all() as { id: string }[]).filter(r => !refs.has(`runs:${r.id}`)).length;
    } catch (error) { out.researchDb = `unavailable read-only: ${(error as Error).message.slice(0, 120)}`; }
    finally { db?.close(); }
  } else out.researchDb = 'absent';
  const verdicts = join(root, 'research', 'verdicts');
  if (existsSync(verdicts)) {
    const byKind: Record<string, number> = {};
    for (const file of readdirSync(verdicts)) {
      const kind = /-own-captures\.json$/.test(file) ? 'own-captures' : /-walkforward\.json$/.test(file) ? 'walkforward' : /-screen\.json$/.test(file) ? 'capture-screen' : /\d-verdict\.json$/.test(file) ? 'capture-verdict' : null;
      if (kind && !refs.has(`research/verdicts/${file}`)) byKind[kind] = (byKind[kind] ?? 0) + 1;
    }
    out.verdictReports = byKind;
  }
  return out;
}
const line = (g: TrialGroup) => [g.seq, g.id, g.admittedAt, g.lane, g.kind, g.status, `${g.candidateCount} cand`, g.evaluationHash.slice(0, 12), g.terminal?.outcome ?? ''].join('  ');

if (command === 'summary' || command === 'export') {
  const trials = open(true);
  const body = { registry: trials ? 'present' : 'absent', ...(trials ? trials.summary({ limit }) : {}), unregisteredHistory: unregistered(trials) };
  trials?.close();
  const text = JSON.stringify(body, null, 1) + '\n';
  const out = arg('out');
  if (command === 'export' && out) {
    // Never overwrite: exclusive create (O_EXCL also refuses a pre-placed symlink), after
    // refusing symlink/junction/aliased ancestors. An existing file stays byte-identical.
    const target = assertSafePath(resolve(out));
    try { writeFileSync(target, text, { flag: 'wx' }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Refusing to overwrite existing file: ${target}`);
      throw error;
    }
    console.log(`wrote ${target}`);
  }
  else console.log(text);
} else if (command === 'list') {
  const trials = open(true);
  if (!trials) { console.log('No research trials registry yet.'); process.exit(0); }
  for (const g of trials.list({ lane: arg('lane') ?? undefined, status: arg('status') ?? undefined, limit })) console.log(line(g));
  trials.close();
} else if (command === 'show') {
  const id = args[1];
  const trials = open(true);
  if (!trials || !id) throw new Error('Usage: show <trial-id> (registry must exist)');
  const group = trials.get(id);
  // Local inspection only: includes host, bounded error preview and full input/candidate lists.
  console.log(JSON.stringify({ ...group, listDigestsVerified: trials.verify(id), export: exportGroup(group) }, null, 1));
  trials.close();
} else if (command === 'reconcile') {
  const trials = open(args.includes('--dry-run'));
  if (!trials) { console.log('No research trials registry yet.'); process.exit(0); }
  if (args.includes('--dry-run')) {
    for (const g of trials.started()) console.log(`${line(g)}  owner pid ${g.owner.pid} ${g.owner.host === hostname() ? (processAlive(g.owner.pid) ? 'alive' : 'gone') : 'other-host'} (${g.owner.entry})`);
  } else console.log(JSON.stringify(trials.reconcileDeadOwners({ includeResearchLab: args.includes('--include-research-lab'), recordedBy: 'reconcile-cli' }), null, 1));
  trials.close();
} else if (command === 'migrate') {
  const backup = arg('backup');
  if (!backup) throw new Error('--backup <new-file.sqlite> required');
  if (arg('confirm') !== 'MIGRATE-V2') throw new Error('Explicit --confirm MIGRATE-V2 required');
  console.log(JSON.stringify(ResearchTrials.migrateToV2(dbPath, backup), null, 1));
} else throw new Error(`Unknown command ${command}; use summary | list | show | export | reconcile | migrate`);
