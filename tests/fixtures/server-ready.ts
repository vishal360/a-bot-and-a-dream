export const SERVER_READY_TIMEOUT_MS = 30_000;

type ServerProcess = { exited: Promise<number>; exitCode: number | null; stderr?: ReadableStream | number | null };

async function stderrTail(pipe: ServerProcess['stderr'], redact: readonly string[]): Promise<string> {
  if (!pipe || typeof pipe === 'number' || pipe.locked) return '';
  const reader = pipe.getReader(), decoder = new TextDecoder();
  // Keep enough overlap to redact a token crossing the excerpt boundary.
  const limit = 2000 + Math.max(0, ...redact.map(value => value.length));
  let tail = '';
  const timer = setTimeout(() => { void reader.cancel().catch(() => {}); }, 1000);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      tail = (tail + decoder.decode(value, { stream: true })).slice(-limit);
    }
    tail += decoder.decode();
  } catch { /* Preserve the startup failure even if the child closes its pipe. */ }
  finally { clearTimeout(timer); reader.releaseLock(); }
  for (const secret of redact) if (secret) tail = tail.replaceAll(secret, '[redacted]');
  return tail.slice(-2000);
}

export async function waitForServer(base: string, proc: ServerProcess, redact: readonly string[] = []): Promise<void> {
  const start = performance.now(), controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SERVER_READY_TIMEOUT_MS);
  const exited = proc.exited.then(() => controller.abort());
  try {
    while (proc.exitCode === null && !controller.signal.aborted) {
      try {
        const response = await fetch(base + '/api/health', { signal: controller.signal });
        void response.body?.cancel().catch(() => {});
        if (response.status === 200 && proc.exitCode === null && !controller.signal.aborted) return;
      } catch { /* The listener may still be starting. */ }
      await Promise.race([exited, Bun.sleep(100)]);
    }
  } finally { clearTimeout(timer); }
  const elapsed = Math.round(performance.now() - start), code = proc.exitCode ?? 'still running';
  const stderr = await stderrTail(proc.stderr, redact);
  throw new Error(`Server ${base} failed readiness after ${elapsed} ms (exit ${code})\n${stderr}`);
}
