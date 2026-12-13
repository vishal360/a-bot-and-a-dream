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

/** PORT=0 avoids reserved Windows ranges. Keep one reader for both readiness and post-exit leak checks. */
export function captureServer(proc: ServerProcess & { stdout: ReadableStream<Uint8Array> }, redact: readonly string[] = []) {
  let base = '', text = '';
  const decoder = new TextDecoder();
  const drained = proc.stdout.pipeTo(new WritableStream<Uint8Array>({
    write(chunk) {
      text += decoder.decode(chunk, { stream: true });
      if (text.length > 1_048_576) throw new Error('Server fixture exceeded stdout limit');
      // Require the delimiter in case the port digits arrive in separate chunks.
      if (!base) base = /A Bot and a Dream: (http:\/\/127\.0\.0\.1:\d{1,5})\s/.exec(text)?.[1] ?? '';
    },
    close() { text += decoder.decode(); },
  })).then(() => true, () => false);
  const ready = waitForServer(() => base, proc, redact).then(() => base);
  async function stdout() {
    if (!await drained) throw new Error('Could not capture complete fixture stdout');
    return text;
  }
  return { ready, stdout };
}

export async function waitForServer(address: string | (() => string), proc: ServerProcess, redact: readonly string[] = []): Promise<void> {
  let base = typeof address === 'string' ? address : '';
  const start = performance.now(), controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SERVER_READY_TIMEOUT_MS);
  const exited = proc.exited.then(() => controller.abort());
  try {
    while (proc.exitCode === null && !controller.signal.aborted) {
      if (!base && typeof address === 'function') base = address();
      if (base) try {
        const response = await fetch(base + '/api/health', { signal: controller.signal });
        void response.body?.cancel().catch(() => {});
        if (response.status === 200 && proc.exitCode === null && !controller.signal.aborted) return;
      } catch { /* The listener may still be starting. */ }
      await Promise.race([exited, Bun.sleep(100)]);
    }
  } finally { clearTimeout(timer); }
  const elapsed = Math.round(performance.now() - start), code = proc.exitCode ?? 'still running';
  const stderr = await stderrTail(proc.stderr, redact);
  throw new Error(`Server ${base || '(no loopback banner)'} failed readiness after ${elapsed} ms (exit ${code})\n${stderr}`);
}
