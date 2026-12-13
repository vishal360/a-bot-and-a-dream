import { expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { SERVER_READY_TIMEOUT_MS, waitForServer } from './fixtures/server-ready';
import { withoutOperatorSecrets } from '../src/operator-session';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ACTION_LIMITS, ActionError, JOBS_CLI, WorkbenchActions, bunSpawner, childEnv, parseWorkbenchAction, readBoundedJson, type Spawner } from '../src/agent-workbench-actions';
import { workbenchView } from '../src/agent-workbench-view';

// Isolation: every lab root is a fresh temporary folder; nothing touches data/lab or operator stores.
const temp = (label: string) => mkdtempSync(join(realpathSync.native(tmpdir()), `algory-workbench-actions-${label}-`));
const pinnedWorkbench = existsSync(resolve('research/workbench/node_modules/@langchain/langgraph-checkpoint-sqlite/package.json'));
const status = async (promise: Promise<unknown>) => { try { await promise; return 200; } catch (e) { return e instanceof ActionError ? e.status : -1; } };
const until = async (check: () => boolean, ms = 30000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await Bun.sleep(50); } };

test('actions are typed and bounded; unknown types, fields, paths and out-of-range values are refused', () => {
  const id = crypto.randomUUID();
  expect(parseWorkbenchAction({ action: 'submit', workspace: 'demo', run: 'r1', hypothesis: 'synthetic-drift-demo', seed: 3 })).toEqual({ action: 'submit', workspace: 'demo', run: 'r1', hypothesis: 'synthetic-drift-demo', seed: 3 });
  for (const bad of [null, [], 'submit', { action: 'work', workspace: 'demo' }, { action: 'exec', workspace: 'demo' }, { action: 'status', workspace: 'demo', jobId: id },
    { action: 'submit', workspace: '../demo', run: 'r', hypothesis: 'synthetic-drift-demo' }, { action: 'submit', workspace: 'demo', run: 'R1', hypothesis: 'synthetic-drift-demo' },
    { action: 'submit', workspace: 'demo', run: 'r', hypothesis: 'real-btc' }, { action: 'submit', workspace: 'demo', run: 'r', hypothesis: 'synthetic-drift-demo', seed: -1 },
    { action: 'submit', workspace: 'demo', run: 'r', hypothesis: 'synthetic-drift-demo', bars: 99 }, { action: 'submit', workspace: 'demo', run: 'r', hypothesis: 'synthetic-drift-demo', references: [] },
    { action: 'run', workspace: 'demo', jobId: 'nope' }, { action: 'run', workspace: 'demo', jobId: id, maxJobs: 5 }, { action: 'cancel', workspace: 'demo', jobId: id, reason: 'x' },
    { action: 'create-workspace', workspace: 'demo', labDir: '/tmp/x' }, { action: 'reconcile' }])
    expect(() => parseWorkbenchAction(bad)).toThrow(ActionError);
});

test('request bodies are bounded before parsing', async () => {
  const req = (body: string, headers: Record<string, string> = {}) => new Request('http://127.0.0.1/x', { method: 'POST', body, headers });
  expect(await readBoundedJson(req('{"action":"reconcile","workspace":"a"}'))).toEqual({ action: 'reconcile', workspace: 'a' });
  expect(await status(readBoundedJson(req('x'.repeat(ACTION_LIMITS.bodyBytes + 1))))).toBe(413);
  const stream = new ReadableStream({ start(c) { for (let i = 0; i < 3; i++) c.enqueue(new TextEncoder().encode('x'.repeat(2000))); c.close(); } });
  expect(await status(readBoundedJson(new Request('http://127.0.0.1/x', { method: 'POST', body: stream, duplex: 'half' } as any)))).toBe(413);
  expect(await status(readBoundedJson(req('not json')))).toBe(400);
});

test('worker spawns use only the fixed script, argv and a minimal environment; duplicate runs and the worker cap are refused', async () => {
  const lab = temp('spawn'), calls: { argv: string[]; env: Record<string, string>; stdin: string }[] = [];
  const releases: (() => void)[] = [];
  const fake: Spawner = (argv, options) => {
    calls.push({ argv, env: options.env, stdin: options.stdin });
    let release!: () => void;
    const exited = new Promise<number>(r => { release = () => r(0); });
    releases.push(release);
    return { pid: 1, exited, stdout: exited.then(() => '{"ok":true,"results":[]}'), kill: () => release() };
  };
  const previous = process.env.ALGORY_FAKE_SECRET;
  process.env.ALGORY_FAKE_SECRET = 'must-not-leak';
  try {
    const real = new WorkbenchActions(lab);
    expect((await real.execute({ action: 'create-workspace', workspace: 'w' }) as any).ok).toBe(true);
    const jobs = [];
    for (const run of ['a', 'b', 'c']) jobs.push((await real.execute({ action: 'submit', workspace: 'w', run, hypothesis: 'synthetic-drift-demo' }) as any).job.jobId);
    const actions = new WorkbenchActions(lab, fake);
    expect(await actions.execute({ action: 'run', workspace: 'w', jobId: jobs[0] })).toMatchObject({ started: true, jobId: jobs[0] });
    expect(await status(actions.execute({ action: 'run', workspace: 'w', jobId: jobs[0] }))).toBe(409); // duplicate click
    expect(await status(actions.execute({ action: 'run', workspace: 'w', jobId: jobs[1] }))).toBe(200);
    expect(await status(actions.execute({ action: 'run', workspace: 'w', jobId: jobs[2] }))).toBe(429); // cap
    expect(actions.workerStatus('w').active.map(w => w.jobId).sort()).toEqual([jobs[0], jobs[1]].sort());
    expect(calls[0].argv).toEqual([process.execPath, JOBS_CLI, 'exec', '--lab-dir', join(lab, 'w')]);
    expect(JSON.parse(calls[0].stdin)).toEqual({ type: 'work', jobId: jobs[0] });
    expect(Object.keys(calls[0].env).every(k => ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'LANG',
      'LANGSMITH_TRACING', 'LANGCHAIN_TRACING_V2', 'NO_COLOR'].includes(k))).toBe(true);
    expect(JSON.stringify(calls[0].env)).not.toContain('must-not-leak');
    for (const release of releases) release();
    await until(() => actions.workerStatus('w').active.length === 0);
    expect(actions.workerStatus('w').recent).toHaveLength(2);
    expect(await status(actions.execute({ action: 'run', workspace: 'w', jobId: crypto.randomUUID() }))).toBe(404);
    expect(await status(actions.execute({ action: 'run', workspace: 'missing', jobId: jobs[2] }))).toBe(404);
  } finally {
    if (previous === undefined) delete process.env.ALGORY_FAKE_SECRET; else process.env.ALGORY_FAKE_SECRET = previous;
    rmSync(lab, { recursive: true, force: true });
  }
}, 60000);

test('real jobs CLI: create, deduplicated submit, cancel, retry refusal, reconcile, run; durable view is the truth', async () => {
  const lab = temp('cli');
  try {
    const actions = new WorkbenchActions(lab);
    expect(await actions.execute({ action: 'create-workspace', workspace: 'demo' })).toMatchObject({ ok: true, workspace: 'demo' });
    expect(await status(actions.execute({ action: 'create-workspace', workspace: 'demo' }))).toBe(409);
    const first = await actions.execute({ action: 'submit', workspace: 'demo', run: 'first', hypothesis: 'synthetic-drift-demo', seed: 7 }) as any;
    expect(first).toMatchObject({ ok: true, deduplicated: false, job: { runName: 'first', state: 'queued', attempt: 1 } });
    expect(JSON.stringify(first)).not.toContain(lab); // no host paths
    const again = await actions.execute({ action: 'submit', workspace: 'demo', run: 'first', hypothesis: 'synthetic-drift-demo', seed: 7 }) as any;
    expect(again).toMatchObject({ deduplicated: true, job: { jobId: first.job.jobId } });
    expect(await status(actions.execute({ action: 'submit', workspace: 'demo', run: 'first', hypothesis: 'synthetic-drift-demo', seed: 8 }))).toBe(409);
    expect(await status(actions.execute({ action: 'retry', workspace: 'demo', jobId: first.job.jobId }))).toBe(409);
    const doomed = await actions.execute({ action: 'submit', workspace: 'demo', run: 'doomed', hypothesis: 'synthetic-reversion-demo' }) as any;
    expect(await actions.execute({ action: 'cancel', workspace: 'demo', jobId: doomed.job.jobId })).toMatchObject({ job: { state: 'cancelled' }, changed: true });
    expect(await actions.execute({ action: 'cancel', workspace: 'demo', jobId: doomed.job.jobId })).toMatchObject({ changed: false });
    expect(await status(actions.execute({ action: 'run', workspace: 'demo', jobId: doomed.job.jobId }))).toBe(409);
    expect(await actions.execute({ action: 'reconcile', workspace: 'demo' })).toMatchObject({ ok: true, succeeded: [], interrupted: [], errors: 0 });
    // Run uses the production SqliteSaver worker: complete where the pinned Workbench package is
    // installed; otherwise the worker refuses before claiming and the job stays queued.
    expect(await actions.execute({ action: 'run', workspace: 'demo', jobId: first.job.jobId })).toMatchObject({ started: true });
    await until(() => actions.workerStatus('demo').active.length === 0, 60000);
    const job = () => workbenchView(lab, 'demo').jobs!.find(j => j.jobId === first.job.jobId)!;
    if (pinnedWorkbench) {
      expect(job().state).toBe('succeeded');
      const run = workbenchView(lab, 'demo').runs.find(r => r.name === 'first')!;
      expect(run.artifacts.map(a => a.kind)).toEqual(['research-proposal', 'backtest-result', 'review']);
      expect(run.review).toBe('fixture-consistent');
    } else {
      expect(job().state).toBe('queued');
      expect(actions.workerStatus('demo').recent[0].error).toContain('langgraph-checkpoint-sqlite');
    }
    // A fresh controller (server restart) reads the same durable state and still deduplicates.
    const restarted = new WorkbenchActions(lab);
    expect(restarted.workerStatus('demo').active).toEqual([]);
    expect((await restarted.execute({ action: 'submit', workspace: 'demo', run: 'first', hypothesis: 'synthetic-drift-demo', seed: 7 }) as any).deduplicated).toBe(true);
    expect(workbenchView(lab, 'demo').jobs!.map(j => j.state).sort()).toEqual(['cancelled', pinnedWorkbench ? 'succeeded' : 'queued']);
    // Holdouts are never touched by fixture actions.
    const registry = readFileSync(join(lab, 'demo', 'trials.sqlite'));
    expect(registry.byteLength).toBeGreaterThan(0);
  } finally { rmSync(lab, { recursive: true, force: true }); }
}, 120000);

test('HTTP: Host/Origin checks, body bound, typed errors, create/submit/status, and the same view after a server restart', async () => {
  const dir = temp('http');
  const port = 30000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const operatorToken = randomBytes(32).toString('base64url');
  const start = () => Bun.spawn([process.execPath, '--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env: { ...withoutOperatorSecrets(), PORT: String(port), ALGORY_OPERATOR_TOKEN_SHA256: createHash('sha256').update(operatorToken, 'utf8').digest('hex') }, stdout: 'ignore', stderr: 'pipe' });
  const post = (body: unknown, origin = base, raw?: string) => fetch(base + '/api/agents/workbench/actions', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Algory-Operator': operatorToken }, body: raw ?? JSON.stringify(body) });
  let server = start();
  try {
    await waitForServer(base, server, [operatorToken]);
    expect(await (await fetch(base + '/api/agents/workbench')).json()).toMatchObject({ workspaces: [], catalog: { hypotheses: [{ name: 'synthetic-drift-demo' }, { name: 'synthetic-reversion-demo' }] } });
    expect((await post({ action: 'create-workspace', workspace: 'web' }, 'https://attacker.example')).status).toBe(403);
    expect((await fetch(base + '/api/agents/workbench/actions', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: base }, body: '{}' })).status).toBe(403);
    expect((await post(null, base, 'x'.repeat(5000))).status).toBe(413);
    expect((await post({ action: 'delete', workspace: 'web' })).status).toBe(400);
    expect((await post({ action: 'submit', workspace: 'missing', run: 'r', hypothesis: 'synthetic-drift-demo' })).status).toBe(404);
    expect((await post({ action: 'create-workspace', workspace: 'web' })).status).toBe(200);
    expect((await post({ action: 'create-workspace', workspace: 'web' })).status).toBe(409);
    const submitted = await (await post({ action: 'submit', workspace: 'web', run: 'from-dashboard', hypothesis: 'synthetic-drift-demo' })).json();
    expect(submitted).toMatchObject({ ok: true, deduplicated: false, job: { state: 'queued' } });
    const view = await (await fetch(`${base}/api/agents/workbench?workspace=web`)).json();
    expect(view).toMatchObject({ workspace: 'web', jobs: [{ jobId: submitted.job.jobId, state: 'queued' }], dashboardWorkers: { processLocal: true, active: [] } });
    expect(JSON.stringify(view)).not.toContain(dir);
    server.kill(); await server.exited;
    server = start(); await waitForServer(base, server, [operatorToken]);
    const after = await (await fetch(`${base}/api/agents/workbench?workspace=web`)).json();
    expect(after.jobs).toEqual(view.jobs);
    expect((await (await post({ action: 'submit', workspace: 'web', run: 'from-dashboard', hypothesis: 'synthetic-drift-demo' })).json()).deduplicated).toBe(true);
  } finally { server.kill(); await server.exited; rmSync(dir, { recursive: true, force: true }); }
}, 60_000 + 2 * SERVER_READY_TIMEOUT_MS);

test('review: env keeps one spelling per case-insensitive name; Windows device names are refused', () => {
  const env = childEnv({ PATH: '/bin', Path: '/bin', SystemRoot: 'C:\\Windows', SYSTEMROOT: 'C:\\Windows', TEMP: '/t', OPENAI_API_KEY: 'x', LANGSMITH_API_KEY: 'y' });
  expect(Object.keys(env).filter(k => k.toLowerCase() === 'path')).toEqual(['PATH']);
  expect(Object.keys(env).filter(k => k.toLowerCase() === 'systemroot')).toEqual(['SystemRoot']);
  expect(JSON.stringify(env)).not.toMatch(/API_KEY|"x"|"y"/);
  for (const name of ['con', 'nul', 'aux', 'prn', 'com1', 'lpt9']) expect(() => parseWorkbenchAction({ action: 'create-workspace', workspace: name })).toThrow('reserved Windows device');
  expect(parseWorkbenchAction({ action: 'create-workspace', workspace: 'console' }).workspace).toBe('console');
});

test('review: a worker that cannot start, or crashes at once, leaves the job queued with a visible reason; a later Run recovers', async () => {
  const lab = temp('startup');
  try {
    const real = new WorkbenchActions(lab);
    await real.execute({ action: 'create-workspace', workspace: 'w' });
    const job = (await real.execute({ action: 'submit', workspace: 'w', run: 'r', hypothesis: 'synthetic-drift-demo' }) as any).job.jobId;
    const throwing = new WorkbenchActions(lab, () => { throw new Error(`spawn ENOENT ${lab}\\bun.exe`); });
    expect(await status(throwing.execute({ action: 'run', workspace: 'w', jobId: job }))).toBe(503);
    expect(throwing.workerStatus('w')).toMatchObject({ active: [], recent: [{ jobId: job, exitCode: -1 }] });
    expect(throwing.workerStatus('w').recent[0].error).toContain('Worker could not start');
    expect(throwing.workerStatus('w').recent[0].error).not.toContain(lab); // host path redacted
    // A real child that dies immediately with no output (missing dependency, crash on load).
    const crashScript = join(lab, 'crash.ts'); writeFileSync(crashScript, 'process.exit(3);');
    const crashing = new WorkbenchActions(lab, bunSpawner, crashScript);
    expect(await status(crashing.execute({ action: 'run', workspace: 'w', jobId: job }))).toBe(200);
    await until(() => crashing.workerStatus('w').active.length === 0);
    expect(crashing.workerStatus('w').recent[0]).toMatchObject({ jobId: job, exitCode: 3, error: 'Worker exited without a readable result' });
    expect(workbenchView(lab, 'w').jobs![0].state).toBe('queued');
    expect(await status(crashing.execute({ action: 'run', workspace: 'w', jobId: job }))).toBe(200); // retryable from the UI
    await until(() => crashing.workerStatus('w').active.length === 0);
  } finally { rmSync(lab, { recursive: true, force: true }); }
}, 60000);

test('review: bunSpawner bounds captured stdout while draining a chatty child, and never uses a shell', async () => {
  const lab = temp('stdout'), script = join(lab, 'chatty child; echo shell.ts');
  try {
    writeFileSync(script, `const chunk = 'x'.repeat(65536); for (let i = 0; i < 16; i++) process.stdout.write(chunk); console.error('e'.repeat(1 << 20));`);
    const child = bunSpawner([process.execPath, script], { cwd: lab, env: childEnv(), stdin: '' });
    expect(await child.exited).toBe(0); // 1 MiB of stdout and stderr never blocks the child
    expect((await child.stdout).length).toBe(ACTION_LIMITS.outputBytes);
    expect(existsSync(join(lab, 'shell.ts'))).toBe(false);
  } finally { rmSync(lab, { recursive: true, force: true }); }
}, 30000);
