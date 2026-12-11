/** Test child process: runs ONE real job command ('work', 'cancel' or 'retry') with per-point actions.
 *  argv: <labDir> <json spec>; spec = { command, jobId?, reason?, actions: { [point]: 'hold' | 'crash' }, release? }
 *  hold: print READY <point>, then wait until the release file exists. crash: SIGKILL, no cleanup. */
import { MemorySaver } from '@langchain/langgraph';
import { existsSync, writeSync } from 'node:fs';
import { executeJobCommand, JobStore } from '../../src/jobs';

const [labDir, specText] = process.argv.slice(2);
const spec = JSON.parse(specText) as { command: 'work' | 'cancel' | 'retry'; jobId?: string; reason?: string; actions: Record<string, 'hold' | 'crash'>; release?: string; mode?: 'sqlite' };
const hooks = { at: async (point: string) => {
  const action = spec.actions[point];
  if (action === 'crash') {
    writeSync(1, `CRASH ${point}\n`);
    process.kill(process.pid, 'SIGKILL');
  }
  if (action === 'hold') {
    console.log(`READY ${point}`);
    const deadline = Date.now() + 30000;
    while (!(spec.release && existsSync(spec.release)) && Date.now() < deadline) await Bun.sleep(20);
  }
} };
// Only this child pauses. Both retry callers can finish their real state read before
// either enters the unmodified SQLite compare-and-append transaction.
if (spec.command === 'retry' && spec.actions['before-retry-append'] === 'hold') {
  const append = JobStore.prototype.transition;
  JobStore.prototype.transition = function (...args) {
    const [id, state, , options] = args;
    if (id !== spec.jobId || state !== 'queued') throw new Error('Unexpected retry transition');
    writeSync(1, `READY before-retry-append:${options?.expectedSeq}:${options?.attempt}\n`);
    const deadline = Date.now() + 15000;
    while (!spec.release || !existsSync(spec.release)) {
      if (Date.now() >= deadline) throw new Error('Retry barrier timed out');
      Bun.sleepSync(10);
    }
    return append.apply(this, args);
  };
}
const command = { type: spec.command, ...(spec.jobId && { jobId: spec.jobId }), ...(spec.reason && { reason: spec.reason }) };
try {
  const result = await executeJobCommand(labDir, command, {
    hooks,
    ...(spec.mode === 'sqlite' ? {} : { checkpointer: { saver: new MemorySaver(), label: 'injected-test' } }),
  });
  console.log(`RESULT ${JSON.stringify(result)}`);
} catch (error) { console.log(`REFUSED ${(error as Error).message}`); }
