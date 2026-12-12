import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Isolation: every server runs in a fresh temporary cwd on a random loopback port; operator data is never touched.
const scratch = (label: string) => mkdtempSync(join(realpathSync.native(tmpdir()), `algory-operator-session-${label}-`));
const JOB_ID = '00000000-0000-0000-0000-000000000000';
// Every state-changing route in the server POST branch (RESEARCH.md "State-changing routes").
const STATE_CHANGING = ['agents/workbench/actions', 'research/jobs', `research/jobs/${JOB_ID}/cancel`, `research/jobs/${JOB_ID}/rerun`,
  'paper/session', 'paper/fee-profile', 'paper/baseline-reconcile', 'paper/market', 'paper/protection', 'paper/leverage', 'paper/mainnet-order', 'paper/cancel', 'paper/order', 'paper/flatten',
  'risk/allocation', 'risk/save', 'halt', 'reset', 'stats/reset', 'fleet/brake', 'connections/save', 'connections/delete', 'connections/sync', 'lighter/save', 'lighter/delete', 'lighter/sync',
  'ingestion-token', 'fills/import', 'bots/add', 'command', 'backtest', 'promote', 'agents/enable', 'agents/disable', 'agents/tick', 'agents/promote', 'agents/lock',
  'alerts/acknowledge', 'alerts/test', 'fleet/enable', 'fleet/disable', 'fleet/create', 'fleet/update', 'fleet/delete', 'fleet/start', 'fleet/pause', 'fleet/backtest',
  // A route that does not exist yet is still denied: the check runs before routing.
  'future/unlisted-route'];

const filesUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]);

test('every state-changing POST requires the operator token and the token never leaks', async () => {
  const dir = scratch('routes');
  const port = 40000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const token = randomBytes(32).toString('base64url'), wrong = randomBytes(32).toString('base64url');
  const proc = Bun.spawn([process.execPath, '--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env: { ...process.env, PORT: String(port), ALGORY_OPERATOR_TOKEN: token }, stdout: 'pipe', stderr: 'pipe' });
  const post = (path: string, headers: Record<string, string> = {}, origin = base) => fetch(base + '/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: '{}' });
  const bodies: string[] = [];
  const text = async (response: Response) => { const body = await response.text(); bodies.push(body); return body; };
  let db: Database | null = null;
  try {
    let ready = false;
    for (let i = 0; i < 200; i++) { try { ready = (await fetch(base + '/api/health')).ok; } catch {} if (ready) break; await Bun.sleep(50); }
    expect(ready).toBe(true);
    for (const route of STATE_CHANGING) {
      for (const headers of [{}, { 'X-Algory-Operator': wrong }, { 'X-Algory-Operator': '' }, { 'X-Algory-Operator': token.slice(1) }] as Record<string, string>[]) {
        const response = await post(route, headers);
        expect({ route, status: response.status }).toEqual({ route, status: 401 });
        expect(JSON.parse(await text(response)).error).toStartWith('Operator session token required');
      }
    }
    // The Origin/content-type 403 stays first, with or without a token.
    for (const headers of [{}, { 'X-Algory-Operator': token }] as Record<string, string>[]) {
      const crossSite = await post('halt', headers, 'https://attacker.example');
      expect(crossSite.status).toBe(403); expect(JSON.parse(await text(crossSite)).error).toBe('Same-origin JSON requests required');
    }
    const plain = await fetch(base + '/api/halt', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: base }, body: '{}' });
    expect(plain.status).toBe(403); await text(plain);
    // Reads need no operator header.
    for (const path of ['health', 'state', 'operations']) { const response = await fetch(base + '/api/' + path); expect(response.status).toBe(200); await text(response); }
    // The correct token reaches the route; the ingest branch keeps its own bearer token.
    const rotated = await post('ingestion-token', { 'X-Algory-Operator': token });
    expect(rotated.status).toBe(200);
    const { token: ingestionToken } = await rotated.json();
    const heartbeat = await fetch(base + '/api/ingest/heartbeat', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ingestionToken}` }, body: JSON.stringify({ botId: 'atlas', message: 'ready' }) });
    expect(heartbeat.status).toBe(200); await text(heartbeat);
    const badIngest = await fetch(base + '/api/ingest/heartbeat', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ botId: 'atlas' }) });
    expect(badIngest.status).toBe(401); await text(badIngest);
    for (const path of ['state', 'operations']) { const response = await fetch(base + '/api/' + path); await text(response); }
    for (const body of bodies) expect(body).not.toContain(token);
  } finally { proc.kill(); await proc.exited; }
  try {
    const stdout = await new Response(proc.stdout).text(), stderr = await new Response(proc.stderr).text();
    expect(stdout).toContain('Operator session: launcher-supplied token in use');
    expect(stdout).not.toContain(token); expect(stderr).not.toContain(token); expect(stdout).not.toContain('#operator=');
    // No file the server wrote under its cwd contains the token.
    const files = filesUnder(dir);
    expect(files.some(file => file.endsWith('terminal.sqlite'))).toBe(true);
    for (const file of files) expect({ file, leaked: readFileSync(file).includes(token) }).toEqual({ file, leaked: false });
    // Every column of every table in the terminal store, including the audit table.
    db = new Database(join(dir, 'data', 'terminal.sqlite'), { readonly: true });
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(row => row.name);
    expect(tables).toContain('audit');
    for (const table of tables) {
      for (const row of db.query(`SELECT * FROM "${table.replaceAll('"', '""')}"`).values()) {
        for (const value of row) {
          if (typeof value === 'string') expect({ table, leaked: value.includes(token) }).toEqual({ table, leaked: false });
          else if (value instanceof Uint8Array) expect({ table, leaked: Buffer.from(value).includes(token) }).toEqual({ table, leaked: false });
        }
      }
    }
  } finally { db?.close(); if (existsSync(dir)) rmSync(dir, { recursive: true, force: true }); }
}, 60000);

test('A server without a supplied token and with piped stdout never prints the operator fragment URL', async () => {
  const dir = scratch('banner');
  const port = 50000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const env: Record<string, string | undefined> = { ...process.env, PORT: String(port) };
  delete env.ALGORY_OPERATOR_TOKEN;
  const proc = Bun.spawn([process.execPath, '--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env, stdout: 'pipe', stderr: 'ignore' });
  let stdout = '';
  try {
    let ready = false;
    for (let i = 0; i < 200; i++) { try { ready = (await fetch(base + '/api/health')).ok; } catch {} if (ready) break; await Bun.sleep(50); }
    expect(ready).toBe(true);
    const reader = proc.stdout.getReader(), decoder = new TextDecoder(), deadline = Date.now() + 15_000;
    while (!stdout.includes('Operator session:') && Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null)]);
      if (!chunk || chunk.done) break;
      stdout += decoder.decode(chunk.value, { stream: true });
    }
  } finally { proc.kill(); await proc.exited; rmSync(dir, { recursive: true, force: true }); }
  expect(stdout).toContain('Operator session:');
  expect(stdout).toContain('stdout is not a terminal'); expect(stdout).not.toContain('#operator=');
}, 30000);
