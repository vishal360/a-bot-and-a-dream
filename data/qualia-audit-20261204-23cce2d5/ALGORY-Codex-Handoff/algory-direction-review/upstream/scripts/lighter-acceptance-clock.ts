import { isIPv4, isIPv6 } from 'node:net';
import { acceptanceCriteria } from '../src/lighter-acceptance';

// A predeclared operational policy, not a UTC attestation or a trading permission.
export const clockPolicy = Object.freeze({ maximumSyncAgeSeconds: 3600,
  maximumUncertaintyMs: acceptanceCriteria.maximumClockDriftMs, recheckMs: 15 * 60 * 1000 });
export type ClockCommand = { exitCode: number | null; stdout: string; stderr: string };
export type ClockEvaluation = ReturnType<typeof evaluateWindowsClock> | ReturnType<typeof evaluateLinuxClock>;
export type ClockObservation = ClockEvaluation & { observedAt: string; observedMono: number; phase: 'starting' | 'observing' | 'finalizing' };

/** Unsupported/localized or incomplete output fails closed; never guess a time source. */
export function evaluateWindowsClock(platform: string, command: ClockCommand) {
  const failures: string[] = [];
  if (!command || typeof command.stdout !== 'string' || typeof command.stderr !== 'string' ||
      (command.exitCode !== null && !Number.isSafeInteger(command.exitCode))) failures.push('Malformed host-clock command evidence');
  const lines = typeof command?.stdout === 'string' ? command.stdout.split(/\r?\n/) : [];
  const field = (name: string) => {
    const matches = lines.filter(line => line.startsWith(`${name}:`));
    return matches.length === 1 ? matches[0].slice(name.length + 1).trim() : null;
  };
  const number = (name: string, seconds = false) => {
    const value = field(name), match = value?.match(seconds ? /^([+-]?\d+(?:\.\d+)?)s$/ : /^(\d+)(?:\s*\([^\r\n]*\))?$/);
    return match ? Number(match[1]) : null;
  };
  const leap = number('Leap Indicator'), stratum = number('Stratum'), source = field('Source');
  const syncAgeSeconds = number('Time since Last Good Sync Time', true), lastSyncError = number('Last Sync Error');
  const phaseOffsetSeconds = number('Phase Offset', true), rootDelaySeconds = number('Root Delay', true), rootDispersionSeconds = number('Root Dispersion', true);
  const uncertaintyMs = phaseOffsetSeconds === null || rootDelaySeconds === null || rootDispersionSeconds === null ? null :
    (Math.abs(phaseOffsetSeconds) + rootDelaySeconds / 2 + rootDispersionSeconds) * 1000;
  if (platform !== 'win32') failures.push('No supported host-clock verification backend for this platform');
  if (command?.exitCode !== 0) failures.push('Windows Time status query failed; synchronized host time is required');
  if (leap !== 0 || stratum === null || stratum < 1 || stratum > 15 || !Number.isInteger(stratum)) failures.push('Windows Time is not reporting a synchronized usable stratum');
  if (!source || /local|free.running|cmos|vm ic|hyper.v|unknown/i.test(source)) failures.push('External time source is missing or unverifiable');
  // Negative delay/dispersion is structurally impossible in NTP and always malformed evidence.
  if (rootDelaySeconds !== null && rootDelaySeconds < 0) failures.push('Negative root delay is malformed clock evidence');
  if (rootDispersionSeconds !== null && rootDispersionSeconds < 0) failures.push('Negative root dispersion is malformed clock evidence');
  // w32time keeps LastSyncError=2 until the next successful poll (1024-2048s). A stale
  // poll is tolerated only while the full error budget stays inside policy.
  const recentGoodStratum = stratum !== null && stratum >= 1 && stratum <= 4 && leap === 0;
  const staleIsTransient = lastSyncError === 2
    && syncAgeSeconds !== null && syncAgeSeconds >= 0 && syncAgeSeconds <= clockPolicy.maximumSyncAgeSeconds
    && recentGoodStratum
    && uncertaintyMs !== null && Number.isFinite(uncertaintyMs) && uncertaintyMs <= clockPolicy.maximumUncertaintyMs
    && rootDispersionSeconds !== null && rootDispersionSeconds < 1.0;
  if (staleIsTransient) {
    // single stale poll with an in-policy error budget - still anchored
  } else if (lastSyncError !== 0 || syncAgeSeconds === null || syncAgeSeconds < 0 || syncAgeSeconds > clockPolicy.maximumSyncAgeSeconds) failures.push('Recent successful Windows Time synchronization is not established');
  if (rootDelaySeconds === null || rootDispersionSeconds === null || uncertaintyMs === null || !Number.isFinite(uncertaintyMs) || uncertaintyMs > clockPolicy.maximumUncertaintyMs)
    failures.push('Reported clock uncertainty exceeds policy or is unavailable');
  return { version: 1, platform, command, policy: clockPolicy, source, leap, stratum, syncAgeSeconds,
    lastSyncError, phaseOffsetSeconds, rootDelaySeconds, rootDispersionSeconds, uncertaintyMs,
    passed: failures.length === 0, failures, utcCertified: false,
    scope: 'OS-reported synchronization only; not independent UTC certification', automationAuthorized: false, executionEnabled: false };
}

/** Linux backend: chrony's machine-readable tracking report (docs/CLOUD_ACCEPTANCE.md).
 *  Fixed absolute binary, fixed arguments, minimal fixed environment. `-c` = CSV, `-n` = numeric
 *  addresses (no DNS). No `-h`: chronyc only uses its default local socket/loopback. `tracking`
 *  is a monitoring query; nothing here sets the clock, adds sources or changes chronyd. */
export const linuxClockBackend = 'chronyc-tracking-csv';
export const linuxClockArgv = Object.freeze(['/usr/bin/chronyc', '-n', '-c', 'tracking']);
export const linuxClockEnvironment = Object.freeze({ LC_ALL: 'C', LANG: 'C', PATH: '/usr/bin:/bin' });
// chrony LEAP_* order: Normal, Insert second, Delete second, Not synchronised (NTP LI 0..3).
const chronyLeap: Readonly<Record<string, number>> = Object.freeze({ Normal: 0, 'Insert second': 1, 'Delete second': 2, 'Not synchronised': 3 });
const CHRONY_LOCAL_REFID = '7F7F0101';
const decimal = (value: string | undefined, signed = true) => value !== undefined && (signed ? /^-?\d+(?:\.\d+)?$/ : /^\d+(?:\.\d+)?$/).test(value) ? Number(value) : null;

/** Chrony uses the first four MD5 bytes of the packed IPv6 address as its protocol reference ID. */
function ipv6ReferenceId(source: string): string | null {
  if (!isIPv6(source) || source.includes('%')) return null;
  const address = new URL(`http://[${source}]/`).hostname.slice(1, -1);
  if (address === '::' || address === '::1' || address.startsWith('ff') || /^::ffff:7f[0-9a-f]{2}:/.test(address)) return null;
  const [left, right] = address.split('::');
  const first = left ? left.split(':') : [], last = right ? right.split(':') : [];
  const words = right === undefined ? first : [...first, ...Array(8 - first.length - last.length).fill('0'), ...last];
  const packed = Buffer.from(words.map(word => word.padStart(4, '0')).join(''), 'hex');
  return new Bun.CryptoHasher('md5').update(packed).digest('hex').slice(0, 8).toUpperCase();
}

/** `chronyc -n -c tracking` CSV (chrony 4.x), 14 fields in the order of the text report:
 *  0 reference ID (8 hex), 1 address (numeric with -n), 2 stratum, 3 ref time (epoch s.ns, the
 *  last reference update), 4 system time offset (s, signed in CSV), 5 last offset, 6 RMS offset,
 *  7 frequency ppm, 8 residual frequency ppm, 9 skew ppm, 10 root delay s, 11 root dispersion s,
 *  12 update interval s, 13 leap status. Age is recomputed from the caller's observedAt so the
 *  same record re-evaluates identically during inspection. Unknown shape fails closed. */
export function evaluateLinuxClock(platform: string, command: ClockCommand, observedAt: string) {
  const failures: string[] = [];
  const wellFormed = !!command && typeof command.stdout === 'string' && typeof command.stderr === 'string' &&
    (command.exitCode === null || Number.isSafeInteger(command.exitCode));
  if (!wellFormed) failures.push('Malformed host-clock command evidence');
  const observedMs = typeof observedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(observedAt) ? Date.parse(observedAt) : NaN;
  if (!Number.isFinite(observedMs)) failures.push('Missing or malformed clock observation time');
  const stdout = wellFormed ? command.stdout : '';
  const lines = stdout.length <= 1024 ? stdout.split('\n').filter((line, i, all) => line !== '' || i !== all.length - 1) : [];
  const fields = lines.length === 1 ? lines[0].split(',') : [];
  const parsed = fields.length === 14;
  if (!parsed) failures.push('chronyc tracking output is not exactly one 14-field CSV record');
  const f = (i: number) => parsed ? fields[i] : undefined;
  const referenceId = /^[0-9A-F]{8}$/.test(f(0) ?? '') ? f(0)! : null;
  const source = f(1) && f(1)!.length <= 64 ? f(1)! : null;
  const stratumText = f(2), stratum = stratumText !== undefined && /^\d{1,2}$/.test(stratumText) ? Number(stratumText) : null;
  const referenceTimeSeconds = decimal(f(3), false);
  const systemTimeOffsetSeconds = decimal(f(4)), lastOffsetSeconds = decimal(f(5)), rmsOffsetSeconds = decimal(f(6), false);
  const frequencyPpm = decimal(f(7)), residualFrequencyPpm = decimal(f(8)), skewPpm = decimal(f(9), false);
  const rootDelaySeconds = decimal(f(10), false), rootDispersionSeconds = decimal(f(11), false), updateIntervalSeconds = decimal(f(12), false);
  const leapStatus = f(13) !== undefined && Object.hasOwn(chronyLeap, f(13)!) ? f(13)! : null;
  const leap = leapStatus === null ? null : chronyLeap[leapStatus];
  if (parsed && [referenceId, source, stratum, referenceTimeSeconds, systemTimeOffsetSeconds, lastOffsetSeconds, rmsOffsetSeconds,
    frequencyPpm, residualFrequencyPpm, skewPpm, rootDelaySeconds, rootDispersionSeconds, updateIntervalSeconds, leapStatus].some(v => v === null))
    failures.push('chronyc tracking field is malformed or out of bounds');
  const uncertaintyMs = systemTimeOffsetSeconds === null || rootDelaySeconds === null || rootDispersionSeconds === null ? null :
    (Math.abs(systemTimeOffsetSeconds) + rootDelaySeconds / 2 + rootDispersionSeconds) * 1000;
  const syncAgeSeconds = referenceTimeSeconds === null || !Number.isFinite(observedMs) ? null : (observedMs - referenceTimeSeconds * 1000) / 1000;
  if (platform !== 'linux') failures.push('No supported host-clock verification backend for this platform');
  if (command?.exitCode !== 0) failures.push('chronyc tracking query failed; synchronized host time is required');
  if (leap !== 0 || stratum === null || stratum < 1 || stratum > 15) failures.push('chrony is not reporting a synchronized usable stratum with normal leap status');
  // The reference must match the selected NTP server's numeric address.
  // Private/link-local provider servers are allowed;
  // zero/local references, loopback daemons and reference clocks (PHC, GPS, ...) are not.
  let externalNtp = false;
  if (referenceId && source && referenceId !== '00000000' && referenceId !== CHRONY_LOCAL_REFID) {
    if (isIPv4(source) && source.split('.').every(part => part === String(Number(part)))) {
      const hex = source.split('.').map(part => Number(part).toString(16).padStart(2, '0')).join('').toUpperCase();
      const firstOctet = Number(source.split('.')[0]);
      externalNtp = hex === referenceId && firstOctet > 0 && firstOctet < 224 && firstOctet !== 127;
    } else externalNtp = ipv6ReferenceId(source) === referenceId;
  }
  if (!externalNtp) failures.push('External NTP reference is missing, local, free-running or not a numeric NTP server');
  if (referenceTimeSeconds === 0) failures.push('chrony has never updated its reference (ref time is zero)');
  // Ref time is chrony's corrected time; Date.now() is the raw system clock, which differs by the
  // reported system offset, and observedAt is floored to whole milliseconds. Anything further in
  // the future than those two bounds is inconsistent evidence.
  if (syncAgeSeconds === null || systemTimeOffsetSeconds === null || syncAgeSeconds < -(Math.abs(systemTimeOffsetSeconds) + 0.001)) failures.push('Reference update time is missing or in the future');
  else if (syncAgeSeconds > clockPolicy.maximumSyncAgeSeconds) failures.push('Recent successful chrony reference update is not established');
  if (rootDelaySeconds === null || rootDispersionSeconds === null || uncertaintyMs === null || !Number.isFinite(uncertaintyMs) || uncertaintyMs > clockPolicy.maximumUncertaintyMs)
    failures.push('Reported clock uncertainty exceeds policy or is unavailable');
  return { version: 2 as const, backend: linuxClockBackend, argv: [...linuxClockArgv], platform, command, policy: clockPolicy, observedAt,
    referenceId, source, stratum, referenceTimeSeconds, leapStatus, leap, syncAgeSeconds, lastSyncError: null,
    systemTimeOffsetSeconds, lastOffsetSeconds, rmsOffsetSeconds, frequencyPpm, residualFrequencyPpm, skewPpm,
    rootDelaySeconds, rootDispersionSeconds, updateIntervalSeconds, uncertaintyMs,
    passed: failures.length === 0, failures, utcCertified: false,
    scope: 'OS-reported synchronization only; not independent UTC certification', automationAuthorized: false, executionEnabled: false };
}

/** Platform dispatch. Windows keeps the exact legacy v1 evaluator; other platforms fail closed. */
export function evaluateHostClock(platform: string, command: ClockCommand, observedAt: string): ClockEvaluation {
  return platform === 'linux' ? evaluateLinuxClock(platform, command, observedAt) : evaluateWindowsClock(platform, command);
}

const canonical = (value: unknown): string => JSON.stringify(value, (_key, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
/** Re-verify one retained clock record from its raw command evidence.
 *  - win32 v1 (legacy): exactly the previous check, re-evaluating the retained command.
 *  - linux v2: re-evaluate with the recorded observedAt and require EVERY evaluated field to
 *    match, so edited ages, sources or uncertainty cannot pass with an unchanged command.
 *  Anything else (mixed version/platform, unknown backend) is refused. */
export function verifyClockRecord(record: any): { passed: boolean; failures: string[] } {
  if (!record || typeof record !== 'object') return { passed: false, failures: ['Malformed clock record'] };
  if (record.platform === 'win32' && record.version === 1 && record.backend === undefined) {
    const result = evaluateWindowsClock(record.platform, record.command ?? { exitCode: null, stdout: '', stderr: '' });
    return { passed: result.passed, failures: result.failures };
  }
  if (record.platform === 'linux' && record.version === 2 && record.backend === linuxClockBackend) {
    const result = evaluateLinuxClock(record.platform, record.command, record.observedAt);
    const { observedMono: _mono, phase: _phase, ...retained } = record;
    if (canonical(result) !== canonical(retained)) return { passed: false, failures: ['Linux clock record fields are inconsistent with its retained chronyc evidence'] };
    return { passed: result.passed, failures: result.failures };
  }
  return { passed: false, failures: ['Unsupported or inconsistent clock record platform/version/backend'] };
}

const bounded = (text: string) => text.length > 8192 ? `${text.slice(0, 8192)}[truncated]` : text;
async function queryWindowsClock(): Promise<ClockCommand> {
  const child = Bun.spawn(['w32tm', '/query', '/status', '/verbose'], { stdout: 'pipe', stderr: 'pipe', timeout: 10000 });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exitCode, stdout, stderr };
}
async function queryChronyTracking(): Promise<ClockCommand> {
  const child = Bun.spawn([...linuxClockArgv], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 10000, env: { ...linuxClockEnvironment } });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exitCode, stdout: bounded(stdout), stderr: bounded(stderr) };
}

/** Read-only: never starts services, sets the clock, changes peers or resynchronizes.
 *  Supported backends: win32 (w32tm status) and linux (chronyc tracking). Others fail closed
 *  without running anything. An injected query replaces the platform's backend (tests only). */
export async function observeHostClock(phase: ClockObservation['phase'], platform = process.platform,
  query?: () => Promise<ClockCommand>): Promise<ClockObservation> {
  const backend = platform === 'win32' ? query ?? queryWindowsClock : platform === 'linux' ? query ?? queryChronyTracking : null;
  let command: ClockCommand;
  try { command = backend ? await backend() : { exitCode: null, stdout: '', stderr: 'Unsupported clock backend' }; }
  catch (e) { command = { exitCode: null, stdout: '', stderr: (e as Error).message }; }
  // Stamp after the query returns: Linux age is measured from this instant.
  const observedAt = new Date().toISOString(), observedMono = performance.now();
  return { ...evaluateHostClock(platform, command, observedAt), observedAt, observedMono, phase };
}

if (import.meta.main) {
  if (process.argv.length > 2) throw new Error('No arguments accepted. This is a read-only host-clock check.');
  const result = await observeHostClock('starting');
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.passed ? 0 : 1;
}
