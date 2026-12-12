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
  'alerts/acknowledge', 'alerts/test', 'operator/bootstrap-code', 'fleet/enable', 'fleet/disable', 'fleet/create', 'fleet/update', 'fleet/delete', 'fleet/start', 'fleet/pause', 'fleet/backtest',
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

/** True when any secret appears in a file under dir or in any text or blob column of the terminal store. */
function leakedAnywhere(dir: string, secrets: string[]): { file: string | null; table: string | null } {
  for (const file of filesUnder(dir)) { const bytes = readFileSync(file); if (secrets.some(secret => bytes.includes(secret))) return { file, table: null }; }
  const db = new Database(join(dir, 'data', 'terminal.sqlite'), { readonly: true });
  try {
    for (const { name } of db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
      for (const row of db.query(`SELECT * FROM "${name.replaceAll('"', '""')}"`).values()) {
        for (const value of row) {
          const text = typeof value === 'string' ? value : value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : '';
          if (secrets.some(secret => text.includes(secret))) return { file: null, table: name };
        }
      }
    }
  } finally { db.close(); }
  return { file: null, table: null };
}

test('a bootstrap code is minted only with the operator token, redeems once after the Origin check, and never leaks', async () => {
  const dir = scratch('bootstrap');
  const port = 40000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const token = randomBytes(32).toString('base64url');
  const proc = Bun.spawn([process.execPath, '--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env: { ...process.env, PORT: String(port), ALGORY_OPERATOR_TOKEN: token }, stdout: 'pipe', stderr: 'pipe' });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}, origin = base) => fetch(base + '/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body) });
  const secrets: string[] = [token], bodies: string[] = [];
  const read = async (response: Response) => { const body = await response.text(); bodies.push(body); return JSON.parse(body); };
  const mint = async () => { const response = await post('operator/bootstrap-code', {}, { 'X-Algory-Operator': token }); expect(response.status).toBe(200); const { code } = await response.json(); expect(/^[A-Za-z0-9_-]{43}$/.test(code)).toBe(true); secrets.push(code); return code as string; };
  try {
    let ready = false;
    for (let i = 0; i < 200; i++) { try { ready = (await fetch(base + '/api/health')).ok; } catch {} if (ready) break; await Bun.sleep(50); }
    expect(ready).toBe(true);
    // Minting needs the operator token.
    const anonymous = await post('operator/bootstrap-code', {});
    expect(anonymous.status).toBe(401); expect((await read(anonymous)).error).toStartWith('Operator session token required');
    const code = await mint();
    // A cross-origin or non-JSON redemption is refused by the 403 check before the code is looked at, so the code survives.
    const crossSite = await post('operator/bootstrap', { code }, {}, 'https://attacker.example');
    expect(crossSite.status).toBe(403); expect((await read(crossSite)).error).toBe('Same-origin JSON requests required');
    const plain = await fetch(base + '/api/operator/bootstrap', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: base }, body: JSON.stringify({ code }) });
    expect(plain.status).toBe(403); await read(plain);
    // A code is never an operator token by itself.
    const codeAsToken = await post('halt', {}, { 'X-Algory-Operator': code });
    expect(codeAsToken.status).toBe(401); await read(codeAsToken);
    for (const body of [{ code: randomBytes(32).toString('base64url') }, {}, { code: 42 }, { code: 'x'.repeat(300) }]) {
      const wrong = await post('operator/bootstrap', body);
      expect(wrong.status).toBe(401); expect(await read(wrong)).toEqual({ error: 'Bootstrap code invalid or expired' });
    }
    const malformed = await fetch(base + '/api/operator/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: '{not json' });
    expect(malformed.status).toBe(401); await read(malformed);
    const redeemed = await post('operator/bootstrap', { code });
    expect(redeemed.status).toBe(200);
    const { token: browser } = await redeemed.json();
    expect(typeof browser === 'string' && /^[A-Za-z0-9_-]{43}$/.test(browser) && browser !== token && browser !== code).toBe(true);
    secrets.push(browser);
    const replay = await post('operator/bootstrap', { code });
    expect(replay.status).toBe(401); expect(await read(replay)).toEqual({ error: 'Bootstrap code invalid or expired' });
    // The browser token reaches a state-changing route.
    const acknowledged = await post('alerts/acknowledge', {}, { 'X-Algory-Operator': browser });
    expect(acknowledged.status === 401).toBe(false); await read(acknowledged);
    // A second launcher Open mints a fresh code that also works once.
    const second = await mint();
    const again = await post('operator/bootstrap', { code: second });
    expect(again.status).toBe(200); const { token: browser2 } = await again.json(); secrets.push(browser2);
    expect((await post('halt', {}, { 'X-Algory-Operator': browser2 })).status).toBe(200);
    for (const path of ['state', 'operations']) await read(await fetch(base + '/api/' + path));
    for (const body of bodies) expect(secrets.some(secret => body.includes(secret))).toBe(false);
  } finally { proc.kill(); await proc.exited; }
  try {
    const stdout = await new Response(proc.stdout).text(), stderr = await new Response(proc.stderr).text();
    expect(stdout).toContain('Operator session: launcher-supplied token in use');
    expect(secrets.some(secret => stdout.includes(secret) || stderr.includes(secret))).toBe(false);
    expect(stdout.includes('#operator=') || stdout.includes('bootstrap')).toBe(false);
    expect(leakedAnywhere(dir, secrets)).toEqual({ file: null, table: null });
  } finally { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true }); }
}, 60000);
