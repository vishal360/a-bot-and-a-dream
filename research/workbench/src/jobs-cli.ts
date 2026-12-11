/** Agent Workbench job controls CLI (docs/AGENT_WORKBENCH_JOBS.md). Synthetic fixture only.
 *
 *    bun run src/jobs-cli.ts submit    (--workspace <name> | --lab-dir <path>) --run <name> --hypothesis <catalog-name> [--seed N] [--bars N] [--max-attempts N] [--ref id=sha256]... [--approval <envelope-json>]
 *    bun run src/jobs-cli.ts status    (--workspace | --lab-dir) --job <uuid>
 *    bun run src/jobs-cli.ts list      (--workspace | --lab-dir) [--limit N]
 *    bun run src/jobs-cli.ts cancel    (--workspace | --lab-dir) --job <uuid> [--reason <text>]
 *    bun run src/jobs-cli.ts retry     (--workspace | --lab-dir) --job <uuid>
 *    bun run src/jobs-cli.ts work      (--workspace | --lab-dir) [--job <uuid>] [--max N]
 *    bun run src/jobs-cli.ts reconcile (--workspace | --lab-dir)
 *    bun run src/jobs-cli.ts exec      (--workspace | --lab-dir)      # one JSON command on stdin, at most 16 KiB
 *
 *  Every command prints one JSON document. Exit 0 = the command executed (job outcomes are in the
 *  JSON), 1 = refused or failed, 2 = usage. `work` uses the production SqliteSaver checkpointer. */
import { parseReference } from './hypothesis';
import { workspaceDir } from './workspace';
import { disableTracing } from './checkpointer';
import { JOB_LIMITS, executeJobCommand } from './jobs';

disableTracing();
class Usage extends Error {}
const print = (value: unknown) => console.log(JSON.stringify(value, null, 1));
const COMMANDS = ['submit', 'status', 'list', 'cancel', 'retry', 'work', 'reconcile', 'exec'] as const;
const FLAGS: Record<string, string[]> = {
  submit: ['run', 'hypothesis', 'seed', 'bars', 'max-attempts', 'ref', 'approval'], status: ['job'], list: ['limit'], cancel: ['job', 'reason'], retry: ['job'], work: ['job', 'max'], reconcile: [], exec: [],
};

export function commandFromArgv(argv: string[]): { location: { workspace?: string; labDir?: string }; command: Record<string, unknown> | 'stdin' } {
  const [name, ...rest] = argv;
  if (!name || !(COMMANDS as readonly string[]).includes(name)) throw new Usage(`Unknown command; use ${COMMANDS.join(' | ')}`);
  if (rest.length > 40) throw new Usage('Too many arguments');
  const flags = new Map<string, string>(), refs: string[] = [];
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i]?.startsWith('--') ? rest[i].slice(2) : '', value = rest[i + 1];
    if (!['workspace', 'lab-dir', ...FLAGS[name]].includes(key) || value === undefined || value.startsWith('--')) throw new Usage(`Unknown or incomplete argument ${JSON.stringify(rest[i] ?? '').slice(0, 40)} for ${name}`);
    if (key === 'ref') { refs.push(value); continue; }
    if (flags.has(key)) throw new Usage(`Duplicate --${key}`);
    flags.set(key, value);
  }
  const int = (key: string) => { const v = flags.get(key); if (v === undefined) return undefined; if (!/^\d{1,10}$/.test(v)) throw new Usage(`--${key} must be a non-negative integer`); return Number(v); };
  const location = { workspace: flags.get('workspace'), labDir: flags.get('lab-dir') };
  if (name === 'exec') return { location, command: 'stdin' };
  const command: Record<string, unknown> = { type: name };
  if (flags.has('job')) command.jobId = flags.get('job');
  if (name === 'submit') Object.assign(command, { run: flags.get('run'), hypothesis: flags.get('hypothesis'), seed: int('seed'), bars: int('bars'), maxAttempts: int('max-attempts'), references: refs.length ? refs.map(parseReference) : undefined });
  if (flags.has('approval')) {
    const json = flags.get('approval')!;
    if (Buffer.byteLength(json) > JOB_LIMITS.commandBytes) throw new Usage('--approval exceeds command size limit');
    try { command.approval = JSON.parse(json); } catch { throw new Usage('--approval requires a JSON object'); }
  }
  if (name === 'list') command.limit = int('limit');
  if (name === 'cancel' && flags.has('reason')) command.reason = flags.get('reason');
  if (name === 'work') command.maxJobs = int('max');
  for (const [k, v] of Object.entries(command)) if (v === undefined) delete command[k];
  return { location, command };
}

async function readStdin(): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = Bun.stdin.stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > JOB_LIMITS.commandBytes) {
        await reader.cancel();
        throw new Usage('stdin command exceeds 16 KiB');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new Usage('stdin must be one JSON command object'); }
}

if (import.meta.main) {
  try {
    const { location, command } = commandFromArgv(process.argv.slice(2));
    let dir: string;
    try { dir = workspaceDir(location); } catch (e) { throw new Usage((e as Error).message); }
    const raw = command === 'stdin' ? await readStdin() : command;
    let result;
    try { result = await executeJobCommand(dir, raw); }
    catch (e) { if (/^(Unknown job command|Unknown field|Missing field|Job command must)/.test((e as Error).message)) throw new Usage((e as Error).message); throw e; }
    print(result);
    process.exitCode = 0;
  } catch (error) {
    const usage = error instanceof Usage;
    print({ ok: false, refused: true, error: (error as Error).message.slice(0, 500), synthetic: true, approval: false });
    process.exitCode = usage ? 2 : 1;
  }
}
