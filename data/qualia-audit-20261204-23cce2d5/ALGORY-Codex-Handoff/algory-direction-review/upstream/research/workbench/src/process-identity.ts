/** Exact process-start identity for Workbench workers and run leases (docs/AGENT_WORKBENCH_JOBS.md).
 *
 *  PIDs are reused (quickly on Windows), so "a process with this PID exists" does not mean "the
 *  recorded worker is alive". Records now carry `start`, the process's start identity, and are
 *  judged by it:
 *    linux: `linux:<boot_id>:<starttime ticks>` from /proc (one bounded file read each, no subprocess)
 *    win32: `win32:<creation FILETIME>` from kernel32 OpenProcess + GetProcessTimes via bun:ffi
 *  A recorded worker is ALIVE only if the PID now runs with the same start identity; DEAD if there is
 *  no such process or the PID runs with a different start (reused); UNKNOWN if the probe cannot tell
 *  (permission denied, unsupported platform, FFI failure). Callers fail closed on unknown and on
 *  other hosts: such a holder is never taken over or reconciled away, so no double writer arises.
 *  Records without `start` (written before this change) keep the previous PID-only judgement. */
import { readFileSync } from 'node:fs';
import { processAlive } from '../../../src/research-trials';

export type ProcessProbe = { state: 'running'; start: string } | { state: 'absent' } | { state: 'unknown'; reason: string };
export type Liveness = 'alive' | 'dead' | 'pid-reused' | 'unknown';
export type Holder = { pid: number; start?: string | null };
const START = /^(?:linux:[0-9a-f-]{36}:\d{1,20}|win32:\d{1,20})$/;
export const isStartIdentity = (value: unknown): value is string => typeof value === 'string' && value.length <= 80 && START.test(value);

let bootId: string | null | undefined;
function linuxProbe(pid: number): ProcessProbe {
  if (bootId === undefined) {
    try { const id = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); bootId = /^[0-9a-f-]{36}$/.test(id) ? id : null; }
    catch { bootId = null; }
  }
  if (!bootId) return { state: 'unknown', reason: 'boot id unavailable' };
  let text: string;
  try { text = readFileSync(`/proc/${pid}/stat`, 'utf8').slice(0, 4096); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ESRCH' ? { state: 'absent' } : { state: 'unknown', reason: `proc read ${code ?? 'failed'}` };
  }
  // Fields after the parenthesised command (which may contain spaces or ')'): state is field 3,
  // starttime field 22, i.e. indexes 0 and 19 after the last ')'.
  const rest = text.slice(text.lastIndexOf(')') + 2).split(' ');
  if (rest[0] === 'Z' || rest[0] === 'X') return { state: 'absent' }; // exited, not yet reaped
  return /^\d{1,20}$/.test(rest[19] ?? '') ? { state: 'running', start: `linux:${bootId}:${rest[19]}` } : { state: 'unknown', reason: 'unparsable proc stat' };
}

type Kernel32 = { OpenProcess: (access: number, inherit: number, pid: number) => bigint;
  GetProcessTimes: (handle: bigint, creation: Uint32Array, exited: Uint32Array, kernel: Uint32Array, user: Uint32Array) => number;
  WaitForSingleObject: (handle: bigint, timeout: number) => number; CloseHandle: (handle: bigint) => number };
let kernel32: Kernel32 | null | undefined;
function windowsProbe(pid: number): ProcessProbe {
  if (kernel32 === undefined) {
    try {
      const { dlopen, FFIType } = require('bun:ffi');
      kernel32 = dlopen('kernel32.dll', {
        // A Windows HANDLE is an opaque value. Bun's ptr type is for virtual addresses.
        OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
        GetProcessTimes: { args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
        WaitForSingleObject: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u32 },
        CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
      }).symbols as Kernel32;
    } catch { kernel32 = null; }
  }
  if (!kernel32) return { state: 'unknown', reason: 'kernel32 FFI unavailable' };
  const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, SYNCHRONIZE = 0x100000;
  const WAIT_OBJECT_0 = 0, WAIT_TIMEOUT = 258;
  const handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid);
  if (!handle) {
    // No handle: either no such process, or access denied. GetLastError is not reliable through
    // FFI, so ask the runtime: only a definite "no such process" counts as absent.
    try { process.kill(pid, 0); return { state: 'unknown', reason: 'process exists but cannot be opened' }; }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' ? { state: 'absent' } : { state: 'unknown', reason: 'process cannot be opened' }; }
  }
  try {
    const lifetime = kernel32.WaitForSingleObject(handle, 0);
    if (lifetime === WAIT_OBJECT_0) return { state: 'absent' };
    if (lifetime !== WAIT_TIMEOUT) return { state: 'unknown', reason: 'process signal unavailable' };
    const creation = new Uint32Array(2), exited = new Uint32Array(2), kernel = new Uint32Array(2), user = new Uint32Array(2);
    if (!kernel32.GetProcessTimes(handle, creation, exited, kernel, user)) return { state: 'unknown', reason: 'process times unavailable' };
    const start = (BigInt(creation[1]) << 32n) | BigInt(creation[0]);
    return start === 0n ? { state: 'unknown', reason: 'process creation time unavailable' } : { state: 'running', start: `win32:${start}` };
  } finally { kernel32.CloseHandle(handle); }
}

export function defaultProbe(pid: number): ProcessProbe {
  if (!Number.isSafeInteger(pid) || pid <= 0) return { state: 'absent' };
  try { return process.platform === 'linux' ? linuxProbe(pid) : process.platform === 'win32' ? windowsProbe(pid) : { state: 'unknown', reason: `no start-identity probe on ${process.platform}` }; }
  catch (error) { return { state: 'unknown', reason: `probe failed: ${String((error as Error)?.message ?? error).slice(0, 80)}` }; }
}

let probe: (pid: number) => ProcessProbe = defaultProbe;
/** Test seam (in-process only): replace the probe; returns a restore function. */
export function setProcessProbeForTests(next: (pid: number) => ProcessProbe) { const previous = probe; probe = next; selfCache = undefined; return () => { probe = previous; selfCache = undefined; }; }
export const probeProcess = (pid: number) => probe(pid);

let selfCache: string | null | undefined;
/** This process's own start identity, or null where it cannot be determined (records then stay legacy PID-only). */
export function selfStart(): string | null {
  if (selfCache === undefined) { const p = probe(process.pid); selfCache = p.state === 'running' && isStartIdentity(p.start) ? p.start : null; }
  return selfCache;
}

/** Same-host liveness of a recorded holder. Callers handle other hosts (always fail closed). */
export function holderLiveness(holder: Holder): Liveness {
  if (!Number.isSafeInteger(holder.pid) || holder.pid <= 0) return 'dead';
  if (holder.start == null) return processAlive(holder.pid) ? 'alive' : 'dead'; // legacy record
  if (!isStartIdentity(holder.start)) return 'unknown';
  const now = probe(holder.pid);
  if (now.state === 'absent') return 'dead';
  if (now.state === 'unknown') return 'unknown';
  return now.start === holder.start ? 'alive' : 'pid-reused';
}
/** True only when the holder is exactly this process (same PID AND same start identity). A legacy
 *  record with this PID counts as this process, as before. */
export function isSelf(holder: Holder): boolean {
  if (holder.pid !== process.pid) return false;
  return holder.start == null || (isStartIdentity(holder.start) && holder.start === selfStart());
}
/** Lease tokens are `<uuid>` (legacy) or `<uuid>.<start identity>`; the lease table is unchanged. */
export function leaseToken(): string { const start = selfStart(); return start ? `${crypto.randomUUID()}.${start}` : crypto.randomUUID(); }
export function leaseStart(token: string): string | null { const dot = token.indexOf('.'); return dot < 0 ? null : token.slice(dot + 1); }
