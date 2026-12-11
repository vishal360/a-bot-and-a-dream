import { test, expect } from 'bun:test';
import { clockPolicy, evaluateHostClock, evaluateLinuxClock, evaluateWindowsClock, linuxClockArgv, linuxClockEnvironment, observeHostClock, verifyClockRecord } from '../scripts/lighter-acceptance-clock';

const status = [
  'Leap Indicator: 0(no warning)', 'Stratum: 2 (secondary reference - syncd by (S)NTP)',
  'Source: time.windows.com,0x9', 'Time since Last Good Sync Time: 30.1000000s',
  'Last Sync Error: 0 (The command completed successfully.)', 'Phase Offset: -0.0010000s',
  'Root Delay: 0.0200000s', 'Root Dispersion: 0.0300000s',
].join('\r\n');
const command = { exitCode: 0, stdout: status, stderr: '' };

test('recent external OS synchronization passes only the operational clock policy, never authority', () => {
  const result = evaluateWindowsClock('win32', command);
  expect(result).toMatchObject({ passed: true, source: 'time.windows.com,0x9',
    syncAgeSeconds: 30.1, utcCertified: false, automationAuthorized: false, executionEnabled: false });
  expect(result.uncertaintyMs).toBeCloseTo(41, 8);
});

test('clock failures, local sources, stale synchronization and uncertainty fail closed', () => {
  for (const [before, after] of [
    ['Leap Indicator: 0', 'Leap Indicator: 3'], ['Stratum: 2', 'Stratum: 16'], ['Stratum: 2', 'Stratum: 2.5'],
    ['time.windows.com,0x9', 'Local CMOS Clock'], ['time.windows.com,0x9', 'VM IC Time Synchronization Provider'],
    ['30.1000000s', '3600.0001s'], ['30.1000000s', '-1s'], ['Last Sync Error: 0', 'Last Sync Error: 1'],
    ['-0.0010000s', '-2.001s'], ['Root Dispersion: 0.0300000s', 'Root Dispersion: 3s'],
    ['Root Delay: 0.0200000s', 'Root Delay: -1s'], ['Source:', 'Localized source:'],
  ]) expect(evaluateWindowsClock('win32', { ...command, stdout: status.replace(before, after) }).passed).toBe(false);
  for (const stdout of ['', 'The service has not been started. (0x80070426)', status.replace('Root Delay: 0.0200000s', '')])
    expect(evaluateWindowsClock('win32', { ...command, stdout }).passed).toBe(false);
  expect(evaluateWindowsClock('linux', command).passed).toBe(false);
  expect(evaluateWindowsClock('win32', { ...command, exitCode: 1 }).passed).toBe(false);
});

test('clock policy boundaries are inclusive and incomplete/malformed seconds are never inferred', () => {
  expect(evaluateWindowsClock('win32', { ...command, stdout: status.replace('30.1000000s', '3600s') }).passed).toBe(true);
  for (const value of ['NaNs', 'Infinitys', '1ms', '1s trailing text', '1,2s'])
    expect(evaluateWindowsClock('win32', { ...command, stdout: status.replace('30.1000000s', value) }).passed).toBe(false);
});

test('duplicate status fields and malformed command records fail closed without throwing', () => {
  for (const field of status.split('\r\n'))
    expect(evaluateWindowsClock('win32', { ...command, stdout: `${status}\r\n${field}` }).passed).toBe(false);
  for (const malformed of [null, {}, { ...command, stdout: 42 }, { ...command, stderr: null }, { ...command, exitCode: '0' }])
    expect(evaluateWindowsClock('win32', malformed as any).passed).toBe(false);
});

test('clock observation captures command errors and never invokes a backend on unsupported hosts', async () => {
  let queries = 0;
  const query = async () => { queries++; return command; };
  expect((await observeHostClock('starting', 'win32', query)).passed).toBe(true);
  // linux now has a chrony backend; darwin (and any other platform) still has none.
  expect((await observeHostClock('finalizing', 'darwin', query)).passed).toBe(false);
  expect(queries).toBe(1);
  const failed = await observeHostClock('observing', 'win32', async () => { throw new Error('query failed'); });
  expect(failed.passed).toBe(false); expect(failed.command.stderr).toBe('query failed');
});

test('clock backend uses only the bounded read-only status command', async () => {
  const text = await Bun.file(new URL('../scripts/lighter-acceptance-clock.ts', import.meta.url)).text();
  expect(text).toContain("['w32tm', '/query', '/status', '/verbose']");
  for (const forbidden of ['Start-Service', '/resync', '/config', '/register', 'Set-Date']) expect(text).not.toContain(forbidden);
});
// ---- Linux chrony backend. Field order follows chronyc's tracking report; the sample shape is a
// real `chronyc -c tracking` line (14 fields), with the reference re-pointed at an NTP server.
const observedAt = '2026-11-01T12:00:00.000Z', observedS = Date.parse(observedAt) / 1000;
const csv = (overrides: Record<number, string> = {}) => {
  const f = ['A9FEA97B', '169.254.169.123', '3', (observedS - 30).toFixed(9), '0.000004315', '-0.000003372', '0.000002759',
    '1.274', '-0.005', '0.161', '0.020000000', '0.001000000', '64.2', 'Normal'];
  for (const [i, v] of Object.entries(overrides)) f[Number(i)] = v;
  return f.join(',') + '\n';
};
const linux = (stdout = csv(), extra: Partial<{ exitCode: number | null; stderr: string; at: string }> = {}) =>
  evaluateLinuxClock('linux', { exitCode: extra.exitCode === undefined ? 0 : extra.exitCode, stdout, stderr: extra.stderr ?? '' }, extra.at ?? observedAt);

test('chrony tracking from a provider NTP server passes with the unchanged policy and formula, never authority', () => {
  const result = linux();
  expect(result).toMatchObject({ version: 2, backend: 'chronyc-tracking-csv', passed: true, failures: [], platform: 'linux',
    referenceId: 'A9FEA97B', source: '169.254.169.123', stratum: 3, leapStatus: 'Normal', leap: 0, lastSyncError: null,
    utcCertified: false, automationAuthorized: false, executionEnabled: false, policy: clockPolicy });
  expect(result.syncAgeSeconds).toBeCloseTo(30, 6);
  // |system offset| + root delay / 2 + root dispersion, exactly as on Windows.
  expect(result.uncertaintyMs).toBeCloseTo((0.000004315 + 0.02 / 2 + 0.001) * 1000, 9);
  expect(linux(csv({ 4: '-0.000004315' })).uncertaintyMs).toBe(result.uncertaintyMs);
  // Private, link-local and public IPv4/IPv6 NTP servers are all genuine; no public-address heuristic.
  for (const [refid, address] of [['0A000001', '10.0.0.1'], ['A9FEA9FE', '169.254.169.254'], ['CB00710F', '203.0.113.15'],
    ['9C6F5832', 'fd00:ec2::123'], ['39AB9B37', '2001:db8::1'],
    ['39AB9B37', '2001:0db8:0:0:0:0:0:1']]) expect(linux(csv({ 0: refid, 1: address })).passed).toBe(true);
  // Boundaries are inclusive, matching the Windows backend.
  expect(linux(csv({ 3: (observedS - 3600).toFixed(9) })).passed).toBe(true);
  expect(linux(csv({ 2: '15' })).passed).toBe(true);
  expect(evaluateHostClock('linux', { exitCode: 0, stdout: csv(), stderr: '' }, observedAt)).toEqual(result);
});

test('chrony unsynchronized, local, reference-clock, stale, future and over-budget states fail closed', () => {
  for (const [name, stdout] of [
    ['not synchronised', csv({ 13: 'Not synchronised' })], ['leap insert', csv({ 13: 'Insert second' })], ['leap delete', csv({ 13: 'Delete second' })],
    ['stratum 0', csv({ 2: '0' })], ['stratum 16', csv({ 2: '16' })], ['stratum fraction', csv({ 2: '2.5' })],
    ['ref id 0', csv({ 0: '00000000', 1: '0.0.0.0', 3: '0.000000000' })], ['local reference', csv({ 0: '7F7F0101', 1: '127.127.1.1' })],
    ['loopback daemon', csv({ 0: '7F000001', 1: '127.0.0.1' })], ['ipv6 loopback', csv({ 0: '1A2B3C4D', 1: '::1' })],
    ['mapped loopback', csv({ 0: '1A2B3C4D', 1: '::ffff:127.0.0.1' })], ['refclock PHC', csv({ 0: '50484330', 1: 'PHC0', 2: '1' })],
    ['IPv6 reference mismatch', csv({ 0: '1A2B3C4D', 1: '2001:db8::1' })], ['scoped IPv6', csv({ 0: '89E5301F', 1: 'fe80::1%eth0' })],
    ['IPv6 multicast', csv({ 0: '43EB32C5', 1: 'ff02::1' })], ['IPv4 multicast', csv({ 0: 'E0000001', 1: '224.0.0.1' })],
    ['refclock GPS', csv({ 0: '47505300', 1: 'GPS' })], ['hostname not numeric', csv({ 1: 'time.example.net' })],
    ['refid/address mismatch', csv({ 0: 'A9FEA97C' })], ['zero ref time', csv({ 3: '0.000000000' })],
    ['stale', csv({ 3: (observedS - 3600.001).toFixed(9) })], ['future', csv({ 3: (observedS + 1).toFixed(9) })],
    ['offset over budget', csv({ 4: '2.000000000' })], ['dispersion over budget', csv({ 11: '1.990000000' })],
    ['negative delay', csv({ 10: '-0.001' })], ['negative dispersion', csv({ 11: '-0.001' })], ['negative rms', csv({ 6: '-0.1' })],
    ['NaN', csv({ 4: 'nan' })], ['exponent', csv({ 4: '1e-3' })], ['localized decimal', csv({ 4: '0,000004315' })],
    ['13 fields', csv().replace(',Normal', '')], ['15 fields', csv().replace('\n', ',extra\n')], ['two records', csv() + csv()],
    ['text report', 'Reference ID    : A9FEA97B (169.254.169.123)\nStratum         : 3\n'], ['empty', ''], ['CRLF', csv().replace('\n', '\r\n')],
    ['lowercase refid', csv({ 0: 'a9fea97b' })], ['oversized', csv() + ' '.repeat(2000)],
  ] as const) expect({ name, passed: linux(stdout).passed }).toEqual({ name, passed: false });
  // A future ref time within |system offset| + 1 ms (corrected vs raw clock) is not "future".
  expect(linux(csv({ 3: (observedS + 0.0005).toFixed(9) })).passed).toBe(true);
  expect(linux(csv({ 3: (observedS + 0.0011).toFixed(9) })).passed).toBe(false);
  // Failed or missing command, malformed records, bad observation time and wrong platform.
  expect(linux(csv(), { exitCode: 1 }).passed).toBe(false);
  expect(linux('', { exitCode: null, stderr: "ENOENT: posix_spawn '/usr/bin/chronyc'" }).passed).toBe(false);
  expect(linux('506 Cannot talk to daemon\n', { exitCode: 1 }).passed).toBe(false);
  for (const at of ['', 'not-a-time', '2026-11-01T12:00:00+01:00']) expect(linux(csv(), { at }).passed).toBe(false);
  for (const malformed of [null, {}, { exitCode: 0, stdout: 42, stderr: '' }, { exitCode: '0', stdout: csv(), stderr: '' }])
    expect(evaluateLinuxClock('linux', malformed as any, observedAt).passed).toBe(false);
  expect(evaluateLinuxClock('win32', { exitCode: 0, stdout: csv(), stderr: '' }, observedAt).passed).toBe(false);
  // Windows evaluator is unchanged and still refuses Linux output.
  expect(evaluateWindowsClock('linux', { exitCode: 0, stdout: csv(), stderr: '' }).passed).toBe(false);
});

test('retained Linux clock records re-verify only when every field matches their chronyc evidence', async () => {
  const fresh = Date.now() / 1000;
  const good = JSON.parse(JSON.stringify(await observeHostClock('starting', 'linux', async () => ({ exitCode: 0, stdout: csv({ 3: (fresh - 10).toFixed(9) }), stderr: '' }))));
  expect(good).toMatchObject({ passed: true, phase: 'starting', version: 2 });
  expect(verifyClockRecord(good)).toEqual({ passed: true, failures: [] });
  for (const mutate of [
    (r: any) => { r.syncAgeSeconds = 1; }, (r: any) => { r.uncertaintyMs = 0; }, (r: any) => { r.source = '10.0.0.1'; },
    (r: any) => { r.observedAt = new Date(Date.parse(r.observedAt) + 3600 * 1000).toISOString(); }, // recomputed age goes stale
    (r: any) => { r.command.stdout = r.command.stdout.replace('Normal', 'Not synchronised'); }, (r: any) => { r.passed = false; },
    (r: any) => { r.failures = []; r.extra = true; }, (r: any) => { r.version = 1; }, (r: any) => { r.backend = 'other'; },
    (r: any) => { r.platform = 'win32'; }, (r: any) => { r.argv = ['/usr/bin/chronyc', 'tracking']; }, (r: any) => { r.policy = { ...r.policy, maximumSyncAgeSeconds: 86400 }; },
  ]) {
    const changed = structuredClone(good); mutate(changed); expect(verifyClockRecord(changed).passed).toBe(false);
  }
  // Legacy Windows v1 records keep the exact previous re-evaluation; mixed shapes are refused.
  const windows = { ...evaluateWindowsClock('win32', command), observedAt: new Date().toISOString(), observedMono: 1, phase: 'starting' };
  expect(verifyClockRecord(windows).passed).toBe(true);
  expect(verifyClockRecord({ ...windows, backend: 'chronyc-tracking-csv' }).passed).toBe(false);
  expect(verifyClockRecord({ ...windows, version: 2 }).passed).toBe(false);
  expect(verifyClockRecord({ ...good, platform: 'darwin' }).passed).toBe(false);
  for (const bad of [null, 42, {}]) expect(verifyClockRecord(bad).passed).toBe(false);
});

test('Linux observation records query failures and stamps observedAt after the query returns', async () => {
  const failed = await observeHostClock('observing', 'linux', async () => { throw new Error("ENOENT: posix_spawn '/usr/bin/chronyc'"); });
  expect(failed).toMatchObject({ passed: false, platform: 'linux', command: { exitCode: null, stderr: "ENOENT: posix_spawn '/usr/bin/chronyc'" } });
  const before = Date.now();
  const slow = await observeHostClock('starting', 'linux', async () => { await Bun.sleep(30); return { exitCode: 0, stdout: csv({ 3: (Date.now() / 1000 - 5).toFixed(9) }), stderr: '' }; });
  expect(Date.parse(slow.observedAt)).toBeGreaterThanOrEqual(before + 29);
  expect(slow.passed).toBe(true);
});

test('Linux backend is a fixed read-only local chronyc query with a fixed minimal environment', async () => {
  expect([...linuxClockArgv]).toEqual(['/usr/bin/chronyc', '-n', '-c', 'tracking']);
  expect({ ...linuxClockEnvironment }).toEqual({ LC_ALL: 'C', LANG: 'C', PATH: '/usr/bin:/bin' });
  expect(Object.isFrozen(linuxClockArgv) && Object.isFrozen(linuxClockEnvironment)).toBe(true);
  const text = await Bun.file(new URL('../scripts/lighter-acceptance-clock.ts', import.meta.url)).text();
  expect(text).toContain('Bun.spawn([...linuxClockArgv], { stdin: \'ignore\', stdout: \'pipe\', stderr: \'pipe\', timeout: 10000, env: { ...linuxClockEnvironment } })');
  for (const forbidden of ['makestep', 'settime', 'timedatectl', 'hwclock', "'-h'", 'process.env', 'ALGORY_CHRONY', 'sudo', "'burst'"]) expect(text).not.toContain(forbidden);
});
