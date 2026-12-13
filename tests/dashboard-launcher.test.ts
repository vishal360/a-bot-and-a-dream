import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Isolation: a fresh temporary checkout with a fixture server; never touches the real dashboard or data.
// The fixture token is never printed: assertions compare booleans so a failure cannot echo it.
const FIXTURE_SERVER = [
  "if ('ALGORY_OPERATOR_TOKEN' in process.env) throw new Error('plaintext operator variable reached server');",
  "const expected = process.env.ALGORY_OPERATOR_TOKEN_SHA256; if (!/^[a-f0-9]{64}$/.test(expected ?? '')) throw new Error('missing digest');",
  "const digest = value => new Bun.CryptoHasher('sha256').update(value ?? '').digest('hex');",
  "Bun.serve({hostname:'127.0.0.1',port:Number(process.env.PORT),fetch:(req)=>{",
  "if (req.method === 'POST' && (req.headers.get('origin') !== 'http://127.0.0.1:' + process.env.PORT || !(req.headers.get('content-type') ?? '').startsWith('application/json'))) return Response.json({error:'Same-origin JSON requests required'},{status:403});",
  "if (req.method === 'POST' && (!expected || digest(req.headers.get('x-algory-operator')) !== expected)) return Response.json({error:'Operator session token required'},{status:401});",
  // Like the real server: a one-time code (runtime random) only for a caller holding the operator token.
  "if (req.method === 'POST' && new URL(req.url).pathname === '/api/operator/bootstrap-code') return Response.json({code: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')});",
  "return Response.json({status:'ok',liveTrading:false});}});",
].join('');
const psQuote = (value: string) => `'${value.replace(/'/g, "''")}'`;
// Run Windows PowerShell 5.1 as Dashboard.cmd does, without an inherited PowerShell 7 module path. CI steps run
// under pwsh 7, and with its PSModulePath 5.1 cannot load Microsoft.PowerShell.Security (Get-Acl, ConvertTo-SecureString).
const psEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PSMODULEPATH'));
// Failure diagnostics only: files left under the fixture root and live processes whose command line or image names it.
const holders = (root: string) => {
  let files: string[] = [];
  try { files = readdirSync(root, { recursive: true }).map(String); } catch {}
  const ps = Bun.spawnSync(['powershell.exe', '-NoProfile', '-Command', `$r = ${psQuote(root)}; Get-CimInstance Win32_Process | ` +
    `Where-Object { $_.ProcessId -ne $PID -and (([string]$_.CommandLine).Contains($r) -or ([string]$_.ExecutablePath).Contains($r)) } | ` +
    `ForEach-Object { '{0} {1} parent={2}' -f $_.ProcessId, $_.Name, $_.ParentProcessId }`], { env: psEnv, stdout: 'pipe', stderr: 'pipe', timeout: 30000 });
  return `files=[${files.join(', ')}] processes=[${ps.stdout.toString().trim().split(/\r?\n/).filter(Boolean).join('; ')}] self=${process.pid}`;
};
const powershell = (command: string) => Bun.spawnSync(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { env: psEnv, stdout: 'pipe', stderr: 'pipe', timeout: 60000 });

function launcherFixture(env = psEnv) {
  const root = mkdtempSync(join(tmpdir(), 'abad-launcher-'));
  const script = join(root, 'scripts', 'dashboard-control.ps1');
  const helper = join(root, 'scripts', 'operator-token.ps1');
  mkdirSync(join(root, 'scripts')); mkdirSync(join(root, 'src')); mkdirSync(join(root, 'node_modules'));
  copyFileSync(resolve('scripts/dashboard-control.ps1'), script);
  copyFileSync(resolve('scripts/operator-token.ps1'), helper);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { build: 'bun run build.ts' } }));
  writeFileSync(join(root, 'build.ts'), "import {mkdirSync,writeFileSync} from 'node:fs'; if ('ALGORY_OPERATOR_TOKEN' in process.env || 'ALGORY_OPERATOR_TOKEN_SHA256' in process.env) process.exit(2); mkdirSync('dist',{recursive:true});writeFileSync('dist/index.html','fixture');");
  writeFileSync(join(root, 'src', 'server.ts'), FIXTURE_SERVER);
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('foreign') });
  const port = probe.port!;
  const runtime = join(root, 'data', 'dashboard-launcher');
  const tokenPath = join(runtime, `operator-token-${port}.json`);
  // Output goes to files, not pipes: a cold Start's Start-Process hands the launcher's inheritable handles to the
  // long-lived server, so a captured pipe would not reach EOF until the server exits (spawnSync would wait for its timeout).
  let runs = 0;
  const run = (action: string) => {
    const out = join(root, `run-${++runs}.stdout`), err = join(root, `run-${runs}.stderr`);
    const result = Bun.spawnSync(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action, '-Port', String(port), '-NoBrowser'], { env, stdout: Bun.file(out), stderr: Bun.file(err), timeout: 60000 });
    return { exitCode: result.exitCode, stdout: readFileSync(out), stderr: readFileSync(err) };
  };
  return { root, script, helper, probe, port, runtime, tokenPath, run };
}

test.skipIf(process.platform !== 'win32')('Windows launcher starts/stops only its isolated fixture, detects a foreign listener and hands off an encrypted operator token', async () => {
  const { root, script, helper, probe, port, runtime, tokenPath, run } = launcherFixture();
  const readToken = () => powershell(`. ${psQuote(helper)}; $t = Read-OperatorToken -Runtime ${psQuote(runtime)} -Port ${port}; if ($t) { [Console]::Out.Write($t) }`).stdout.toString().trim();
  // Runs an action with Start-Process shadowed by a recorder, so no browser opens; returns the opened URLs.
  const opened = (action: string) => {
    const result = powershell(`$global:opened = @(); function Start-Process { param([Parameter(Position=0)][string]$FilePath) $global:opened += $FilePath }; ` +
      `& ${psQuote(script)} -Action ${action} -Port ${port} | Out-Null; [Console]::Out.Write((ConvertTo-Json -InputObject @($global:opened) -Compress))`);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return JSON.parse(result.stdout.toString()) as string[];
  };
  const bootstrapUrl = (value: string) => powershell(`. ${psQuote(helper)}; $u = Get-BootstrapUrl -Url 'http://127.0.0.1:${port}' -Token ${psQuote(value)}; if ($u) { [Console]::Out.Write($u) }`).stdout.toString().trim();
  const BOOTSTRAP_URL = new RegExp(`^http://127\\.0\\.0\\.1:${port}/\\?bootstrap=[A-Za-z0-9_-]{43}$`);
  const post = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/api/reset`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, ...headers }, body: '{}' });
  let failure: unknown;
  try {
    const refused = run('Start'); expect(refused.exitCode).not.toBe(0); expect(refused.stderr.toString()).toContain('already occupied');
    expect(run('Stop').exitCode).toBe(0); expect(probe.port).toBe(port);
    expect(existsSync(tokenPath)).toBe(false);
    probe.stop(true);
    const started = run('Start'); expect(started.exitCode, started.stderr.toString()).toBe(0);
    const statePath = join(root, 'data', 'dashboard-launcher', 'owner.json');
    expect(existsSync(statePath)).toBe(true);
    const ownerText = readFileSync(statePath, 'utf8');
    expect(ownerText).not.toContain('operatorToken');
    expect(ownerText).not.toContain('protectedToken');
    const first = JSON.parse(ownerText.replace(/^\uFEFF/, ''));

    // Encrypted token file: present, bound to the owned process, no plaintext at rest, current-user-only ACL.
    expect(existsSync(tokenPath)).toBe(true);
    const token = readToken();
    expect(/^[A-Za-z0-9_-]{43}$/.test(token)).toBe(true);
    const tokenFile = readFileSync(tokenPath, 'utf8');
    expect(tokenFile.includes(token)).toBe(false);
    const record = JSON.parse(tokenFile);
    expect(record.processId).toBe(first.processId);
    expect(record.startTicks).toBe(first.startTicks);
    expect(record.port).toBe(port);
    expect(typeof record.protectedToken).toBe('string');
    expect(Object.keys(record).sort()).toEqual(['port', 'processId', 'protectedToken', 'startTicks']);
    const aclProbe = powershell(`$a = Get-Acl -LiteralPath ${psQuote(tokenPath)}; $r = @($a.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])); ` +
      `[pscustomobject]@{ protected = $a.AreAccessRulesProtected; sids = @($r | ForEach-Object { $_.IdentityReference.Value }); types = @($r | ForEach-Object { [string]$_.AccessControlType }); me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value } | ConvertTo-Json -Compress`);
    expect(aclProbe.exitCode, aclProbe.stderr.toString()).toBe(0);
    const acl = JSON.parse(aclProbe.stdout.toString());
    expect(acl.protected).toBe(true);
    expect([acl.sids].flat()).toEqual([acl.me]);
    expect([acl.types].flat()).toEqual(['Allow']);

    // The token never reaches the redirected log or Status output.
    const status = run('Status').stdout.toString();
    expect(status).toContain('Managed dashboard PID');
    expect(status.includes(token)).toBe(false);
    expect(started.stdout.toString().includes(token)).toBe(false);
    const stdoutLog = join(runtime, 'stdout.log');
    expect(existsSync(stdoutLog) && readFileSync(stdoutLog, 'utf8').includes(token)).toBe(false);

    // The stored token is the one the server holds.
    expect((await post({})).status).toBe(401);
    expect((await post({ 'x-algory-operator': token })).status).not.toBe(401);

    // Bootstrap fallback (A3 failed): the launcher mints a one-time code with its token and opens only ?bootstrap=<code>.
    const minted = bootstrapUrl(token);
    expect(BOOTSTRAP_URL.test(minted)).toBe(true);
    expect(minted.includes(token)).toBe(false);
    expect(bootstrapUrl(token) === minted).toBe(false);
    expect(bootstrapUrl(token.split('').reverse().join(''))).toBe('');
    for (const action of ['Open', 'Start']) {
      const urls = opened(action);
      expect({ action, count: urls.length }).toEqual({ action, count: 1 });
      expect({ action, shape: BOOTSTRAP_URL.test(urls[0]), token: urls[0].includes(token), fragment: urls[0].includes('#') }).toEqual({ action, shape: true, token: false, fragment: false });
    }

    // Warm start reuses the same process and the same encrypted token file.
    const tokenBytes = readFileSync(tokenPath);
    const warm = run('Start'); expect(warm.exitCode, warm.stderr.toString()).toBe(0);
    expect(warm.stdout.toString()).toContain('Dashboard ready');
    expect(warm.stdout.toString().includes(token)).toBe(false);
    expect(JSON.parse(readFileSync(statePath, 'utf8').replace(/^\uFEFF/, '')).processId).toBe(first.processId);
    expect(readFileSync(tokenPath).equals(tokenBytes)).toBe(true);
    expect(readToken() === token).toBe(true);

    expect(run('Stop').exitCode).toBe(0); expect(existsSync(statePath)).toBe(false);
    expect(existsSync(tokenPath)).toBe(false);
    expect(run('Stop').exitCode).toBe(0);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    probe.stop(true);
    run('Stop');
    // Exact unique fixture directory returned by mkdtempSync above. A short EBUSY/EPERM wait covers a scanner on
    // the CI image (Bun 1.4.4 ignores rmSync maxRetries). If the root stays busy, report what still holds it,
    // without hiding an earlier assertion failure (which is what usually left a process behind).
    const deadline = performance.now() + 5_000;
    for (;;) {
      try { rmSync(root, { recursive: true, force: true }); break; }
      catch (error) {
        if (!['EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        if (performance.now() <= deadline) { Bun.sleepSync(250); continue; }
        const busy = `fixture root still busy: ${holders(root)}`;
        if (failure instanceof Error) { failure.message += `\n(cleanup) ${busy}`; break; }
        throw new Error(busy, { cause: error });
      }
    }
  }
}, 180000);

for (const failure of ['save', 'owner'] as const) {
  test.skipIf(process.platform !== 'win32')(`launcher rolls back only its child after ${failure} failure`, () => {
    const { root, script, helper, probe, port, runtime, tokenPath, run } = launcherFixture();
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('unrelated') });
    probe.stop(true);
    try {
      // Inject at the handoff in the temporary copy only. Capture the PID before failing.
      const recordPid = `[IO.File]::WriteAllText((Join-Path $Runtime 'started.pid'), [string]$child.Id)`;
      if (failure === 'save') {
        writeFileSync(helper, `\nfunction Save-OperatorToken { ${recordPid}; throw 'injected save failure' }\n`, { flag: 'a' });
      } else {
        const original = readFileSync(script, 'utf8');
        writeFileSync(script, original.replace('$state | ConvertTo-Json | Set-Content', `${recordPid}; throw 'injected owner failure'; $state | ConvertTo-Json | Set-Content`));
      }
      const result = run('Start');
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString().includes(`injected ${failure} failure`)).toBe(true);
      const pid = Number(readFileSync(join(runtime, 'started.pid'), 'utf8'));
      expect(pid).toBeGreaterThan(0);
      expect(powershell(`if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { exit 1 }; exit 0`).exitCode).toBe(0);
      expect(existsSync(tokenPath)).toBe(false);
      expect(existsSync(join(runtime, 'owner.json'))).toBe(false);
      const free = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('free') });
      free.stop(true);
      expect(other.port).toBeGreaterThan(0);
    } finally {
      other.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
}

test.skipIf(process.platform !== 'win32')('a preset plaintext client variable is cleared for the launched server', () => {
  const { root, probe, run } = launcherFixture({ ...psEnv, ALGORY_OPERATOR_TOKEN: 'synthetic-client-only' });
  probe.stop(true);
  try { expect(run('Start').exitCode).toBe(0); }
  finally { run('Stop'); rmSync(root, { recursive: true, force: true }); }
}, 120_000);
