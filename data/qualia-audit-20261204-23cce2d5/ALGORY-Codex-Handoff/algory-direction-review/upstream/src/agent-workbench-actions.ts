/** Dashboard job actions for named synthetic Workbench fixtures (docs/AGENT_WORKBENCH_DASHBOARD.md).
 *
 *  Root-only dependencies: this module never imports LangGraph or research/workbench/src/jobs.ts.
 *  Every job command goes through ONE fixed subprocess, `jobs-cli.ts exec --lab-dir <lab>/<name>`,
 *  with one typed JSON command on stdin, no shell and a minimal allowlisted environment. Durable
 *  truth (dedup, transitions, leases, restart) stays in the workspace stores; the in-memory worker
 *  table below only prevents duplicate clicks from spawning duplicate local processes and is
 *  reported as process-local. Synthetic fixtures only: no network, models, market data, holdouts,
 *  risk, execution or release authority. */
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HYPOTHESIS_CATALOG, HYPOTHESIS_LIMITS } from '../research/workbench/src/hypothesis';
import { NAME, Workspace, initWorkspace } from '../research/workbench/src/workspace';
import { JobStore } from '../research/workbench/src/job-store';

export const WORKBENCH_ACTIONS = ['create-workspace', 'submit', 'run', 'cancel', 'retry', 'reconcile'] as const;
export type WorkbenchActionName = typeof WORKBENCH_ACTIONS[number];
export type WorkbenchAction =
  | { action: 'create-workspace'; workspace: string }
  | { action: 'submit'; workspace: string; run: string; hypothesis: string; seed?: number; bars?: number }
  | { action: 'run' | 'cancel' | 'retry'; workspace: string; jobId: string }
  | { action: 'reconcile'; workspace: string };
export const ACTION_LIMITS = Object.freeze({ bodyBytes: 4096, outputBytes: 64 * 1024, commandTimeoutMs: 30_000, maxQuickCommands: 4, maxWorkers: 2, recentWorkers: 20 });
export const JOBS_CLI = resolve(import.meta.dir, '..', 'research', 'workbench', 'src', 'jobs-cli.ts');
const WORKBENCH_DIR = resolve(import.meta.dir, '..', 'research', 'workbench');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const FIELDS: Record<WorkbenchActionName, { required: string[]; optional: string[] }> = {
  'create-workspace': { required: ['workspace'], optional: [] },
  submit: { required: ['workspace', 'run', 'hypothesis'], optional: ['seed', 'bars'] },
  run: { required: ['workspace', 'jobId'], optional: [] }, cancel: { required: ['workspace', 'jobId'], optional: [] },
  retry: { required: ['workspace', 'jobId'], optional: [] }, reconcile: { required: ['workspace'], optional: [] },
};
/** Variables a Bun child needs to start on Windows and Linux. Nothing else (no keys, tokens or
 *  LangSmith settings) is passed; tracing is forced off. */
const ENV_ALLOW = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'LANG'];

export class ActionError extends Error { constructor(message: string, readonly status: number) { super(message); } }
const fail = (status: number, message: string): never => { throw new ActionError(message, status); };

/** Strict parser: fixed action names, exact field sets, bounded values. */
export function parseWorkbenchAction(raw: unknown): WorkbenchAction {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(400, 'Workbench action must be a JSON object');
  const a = raw as Record<string, unknown>;
  if (typeof a.action !== 'string' || !(WORKBENCH_ACTIONS as readonly string[]).includes(a.action)) fail(400, `Unknown Workbench action; expected ${WORKBENCH_ACTIONS.join(' | ')}`);
  const spec = FIELDS[a.action as WorkbenchActionName];
  for (const key of Object.keys(a)) if (key !== 'action' && !spec.required.includes(key) && !spec.optional.includes(key)) fail(400, `Unknown field for ${a.action}`);
  for (const key of spec.required) if (a[key] === undefined) fail(400, `Missing field ${key}`);
  if (typeof a.workspace !== 'string' || !NAME.test(a.workspace)) fail(400, 'Workspace name must match ^[a-z0-9][a-z0-9-]{0,47}$');
  // Windows device names (con, nul, com1, ...) are not directories there; refuse them on every host.
  if (/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(a.workspace as string)) fail(400, 'Workspace name is a reserved Windows device name');
  if (a.run !== undefined && (typeof a.run !== 'string' || !NAME.test(a.run))) fail(400, 'Run name must match ^[a-z0-9][a-z0-9-]{0,47}$');
  if (a.hypothesis !== undefined && (typeof a.hypothesis !== 'string' || !Object.hasOwn(HYPOTHESIS_CATALOG, a.hypothesis))) fail(400, 'Hypothesis must be a synthetic catalog name');
  if (a.jobId !== undefined && (typeof a.jobId !== 'string' || !UUID.test(a.jobId))) fail(400, 'jobId must be a job UUID');
  const int = (key: string, min: number, max: number) => { if (a[key] !== undefined && (!Number.isSafeInteger(a[key]) || (a[key] as number) < min || (a[key] as number) > max)) fail(400, `${key} must be an integer ${min}..${max}`); };
  int('seed', 0, HYPOTHESIS_LIMITS.maxSeed); int('bars', HYPOTHESIS_LIMITS.minBars, HYPOTHESIS_LIMITS.maxBars);
  return JSON.parse(JSON.stringify(a)) as WorkbenchAction;
}

/** Read at most `limit` bytes of a JSON body; a longer or invalid body is refused before parsing. */
export async function readBoundedJson(req: Request, limit = ACTION_LIMITS.bodyBytes): Promise<unknown> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > limit) fail(413, `Workbench action body exceeds ${limit} bytes`);
  if (!req.body) fail(400, 'Workbench action body is required');
  const reader = req.body!.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) { await reader.cancel(); fail(413, `Workbench action body exceeds ${limit} bytes`); }
    chunks.push(value);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { return fail(400, 'Workbench action body must be one JSON object'); }
}

export type Spawner = (argv: string[], options: { cwd: string; env: Record<string, string>; stdin: string }) =>
  { pid: number; exited: Promise<number>; stdout: Promise<string>; kill: () => void };
/** Default spawner: Bun.spawn with an argv array (never a shell), bounded stdout, stderr discarded. */
export const bunSpawner: Spawner = (argv, options) => {
  const child = Bun.spawn(argv, { cwd: options.cwd, env: options.env, stdin: new TextEncoder().encode(options.stdin), stdout: 'pipe', stderr: 'ignore' });
  const stdout = (async () => {
    const reader = child.stdout.getReader(), chunks: Uint8Array[] = []; let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (bytes < ACTION_LIMITS.outputBytes) chunks.push(value.subarray(0, ACTION_LIMITS.outputBytes - bytes));
      bytes += value.byteLength; // keep draining so a chatty child never blocks on a full pipe
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
  })();
  return { pid: child.pid, exited: child.exited, stdout, kill: () => child.kill() };
};
/** Windows environment names are case-insensitive, and Bun's process.env answers PATH and Path
 *  alike: keep ONE spelling per name so the child block never carries case-variant duplicates. */
export function childEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {}, seen = new Set<string>();
  for (const key of ENV_ALLOW) {
    if (typeof source[key] !== 'string' || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase()); env[key] = source[key]!;
  }
  return { ...env, LANGSMITH_TRACING: 'false', LANGCHAIN_TRACING_V2: 'false', NO_COLOR: '1' };
}

type SafeJob = { jobId: string; runName: string; state: string; effectiveState: string; attempt: number; updatedAt: string };
const safeJob = (job: any): SafeJob | null => job && typeof job.jobId === 'string' ? { jobId: job.jobId, runName: String(job.runName), state: String(job.state),
  effectiveState: String(job.effectiveState ?? job.state), attempt: Number(job.attempt), updatedAt: String(job.updatedAt) } : null;
const ids = (value: unknown) => Array.isArray(value) ? value.filter(v => typeof v === 'string' && UUID.test(v)).slice(0, 200) : [];

/** One controller per server: lab root is fixed at construction, never taken from a request. */
export class WorkbenchActions {
  private quick = 0;
  private readonly workers = new Map<string, { workspace: string; startedAt: string }>();
  private readonly recent: { jobId: string; workspace: string; exitCode: number; endedAt: string; error: string | null }[] = [];
  constructor(private readonly lab: string, private readonly spawn: Spawner = bunSpawner, private readonly script = JOBS_CLI, private readonly runtime = process.execPath) {}

  /** Fixed catalog for the submission form. */
  static catalog() {
    return { hypotheses: Object.entries(HYPOTHESIS_CATALOG).map(([name, entry]) => ({ name, statement: entry.statement })),
      limits: { seed: [0, HYPOTHESIS_LIMITS.maxSeed], bars: [HYPOTHESIS_LIMITS.minBars, HYPOTHESIS_LIMITS.maxBars] } };
  }
  /** Process-local worker table (not durable truth; the job store is). */
  workerStatus(workspace?: string) {
    const filter = <T extends { workspace: string }>(rows: T[]) => workspace ? rows.filter(r => r.workspace === workspace) : rows;
    return { processLocal: true as const, active: filter([...this.workers].map(([jobId, w]) => ({ jobId, workspace: w.workspace, startedAt: w.startedAt }))),
      recent: filter(this.recent.slice()).map(({ workspace: _w, ...r }) => r) };
  }
  private dir(workspace: string) { return join(this.lab, workspace); }
  private sanitize(text: string) {
    return text.split(this.lab).join('<lab>').split(WORKBENCH_DIR).join('<workbench>')
      .split(this.runtime).join('<bun>').replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 300);
  }

  async execute(raw: unknown) {
    const action = parseWorkbenchAction(raw);
    if (action.action === 'create-workspace') return this.create(action.workspace);
    if (!existsSync(this.dir(action.workspace))) fail(404, 'Unknown fixture workspace');
    if (action.action === 'run') return this.run(action.workspace, action.jobId);
    const command = action.action === 'submit' ? { type: 'submit', run: action.run, hypothesis: action.hypothesis, ...(action.seed === undefined ? {} : { seed: action.seed }), ...(action.bars === undefined ? {} : { bars: action.bars }) }
      : action.action === 'cancel' ? { type: 'cancel', jobId: action.jobId, reason: 'dashboard request' }
      : action.action === 'retry' ? { type: 'retry', jobId: action.jobId } : { type: 'reconcile' };
    const out = await this.command(action.workspace, command);
    if (action.action === 'reconcile') return { ok: true, action: 'reconcile', workspace: action.workspace, synthetic: true,
      succeeded: ids(out.succeeded), interrupted: ids(out.interrupted), cancelled: ids(out.cancelled), pending: ids(out.pending), unknownLiveness: ids(out.skippedUnknown), errors: Array.isArray(out.errors) ? out.errors.length : 0 };
    return { ok: true, action: action.action, workspace: action.workspace, synthetic: true, job: safeJob(out.job),
      ...(typeof out.deduplicated === 'boolean' ? { deduplicated: out.deduplicated } : {}), ...(typeof out.changed === 'boolean' ? { changed: out.changed } : {}),
      ...(typeof out.note === 'string' ? { note: this.sanitize(out.note) } : {}) };
  }

  /** In-process: a new directory under the fixed lab root; existing directories are never adopted. */
  private create(workspace: string) {
    mkdirSync(this.lab, { recursive: true });
    try { const sentinel = initWorkspace(this.dir(workspace)); return { ok: true, action: 'create-workspace', workspace, createdAt: sentinel.createdAt, synthetic: true }; }
    catch (error) { return fail(409, /Refusing to adopt/.test((error as Error).message) ? 'A directory with that name already exists; choose another workspace name' : this.sanitize((error as Error).message)); }
  }

  /** Quick command: awaited subprocess with a timeout. Exit 0 -> result; 1 -> 409; 2 -> 400. */
  private async command(workspace: string, command: Record<string, unknown>): Promise<any> {
    if (this.quick >= ACTION_LIMITS.maxQuickCommands) fail(429, 'Too many Workbench actions in progress; try again shortly');
    this.quick++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let child: ReturnType<Spawner>;
      try {
        child = this.spawn([this.runtime, this.script, 'exec', '--lab-dir', this.dir(workspace)],
          { cwd: WORKBENCH_DIR, env: childEnv(), stdin: JSON.stringify(command) });
      } catch {
        return fail(503, 'The Workbench command could not start');
      }
      const timedOut = new Promise<'timeout'>(r => { timer = setTimeout(() => r('timeout'), ACTION_LIMITS.commandTimeoutMs); });
      const result = await Promise.race([Promise.all([child.exited, child.stdout]), timedOut]).catch(() => null);
      if (result === 'timeout') { child.kill(); return fail(504, 'The Workbench command timed out; refresh status, the job store is authoritative'); }
      if (!result) return fail(503, 'The Workbench command did not return a result; refresh status');
      const [code, stdout] = result;
      let out: any = null;
      try { out = JSON.parse(stdout); } catch { out = null; }
      if (code === 0 && out?.ok) return out;
      return fail(code === 2 ? 400 : 409, this.sanitize(String(out?.error ?? 'The Workbench command failed')));
    } finally {
      clearTimeout(timer);
      this.quick--;
    }
  }

  /** Run: durable pre-check (queued), then a background worker for exactly that job. The response
   *  returns immediately; progress comes from polling the durable view. The worker's own claim is
   *  the authoritative dedup: a second worker for the same job is refused by the job store. */
  private async run(workspace: string, jobId: string) {
    if (this.workers.has(jobId)) fail(409, 'A dashboard worker for this job is already running');
    if (this.workers.size >= ACTION_LIMITS.maxWorkers) fail(429, 'The dashboard worker limit is reached; wait for a running job to finish');
    const state = this.durableState(workspace, jobId);
    if (state !== 'queued') fail(409, `Job is ${state}; only queued jobs can be run`);
    const startedAt = new Date().toISOString();
    let child: ReturnType<Spawner>;
    try { child = this.spawn([this.runtime, this.script, 'exec', '--lab-dir', this.dir(workspace)], { cwd: WORKBENCH_DIR, env: childEnv(), stdin: JSON.stringify({ type: 'work', jobId }) }); }
    catch (error) {
      // Nothing was claimed: the job stays queued. Record the reason where the panel shows it.
      this.note({ jobId, workspace, exitCode: -1, endedAt: new Date().toISOString(), error: `Worker could not start: ${this.sanitize((error as Error).message)}` });
      return fail(503, 'The Workbench worker could not start; the job is still queued');
    }
    this.workers.set(jobId, { workspace, startedAt });
    void (async () => {
      let exitCode = -1, error: string | null = null;
      try {
        const [code, stdout] = await Promise.all([child.exited, child.stdout]);
        exitCode = code;
        try {
          const parsed = JSON.parse(stdout);
          if (!parsed?.ok || exitCode !== 0) error = this.sanitize(String(parsed?.error ?? 'The worker did not complete normally'));
          else if (parsed.results?.[0]?.deferred) error = 'Another worker holds the run or the job changed before this worker could claim it';
        } catch { error = 'Worker exited without a readable result'; }
      } catch (e) { error = this.sanitize((e as Error).message); }
      finally {
        this.workers.delete(jobId);
        this.note({ jobId, workspace, exitCode, endedAt: new Date().toISOString(), error });
      }
    })();
    return { ok: true, action: 'run', workspace, synthetic: true, started: true, jobId, startedAt,
      note: 'Worker started in a separate process. Poll the workspace view for durable job state; nothing here is instant.' };
  }
  private note(entry: WorkbenchActions['recent'][number]) {
    this.recent.unshift(entry);
    this.recent.length = Math.min(this.recent.length, ACTION_LIMITS.recentWorkers);
  }
  private durableState(workspace: string, jobId: string): string {
    let ws: Workspace;
    try { ws = Workspace.open(this.dir(workspace), { readonly: true }); } catch { return fail(409, 'The fixture workspace failed validation'); }
    try {
      const store = JobStore.open(ws, { readonly: true });
      if (!store) return fail(404, 'Unknown job');
      try { const view = store.view(jobId); if (!view) fail(404, 'Unknown job'); return view!.effectiveState; }
      finally { store.close(); }
    } finally { ws.close(); }
  }
}
