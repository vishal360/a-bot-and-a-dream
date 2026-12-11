/** Test child process: runs the REAL job worker against a workspace. At one workflow point it can
 *  hold (print READY, wait until a release file exists) or crash (SIGKILL, no cleanup).
 *  argv: <labDir> <jobId|next> <memory|sqlite> <point|none> <hold|crash|none> <releaseFile|-> */
import { MemorySaver } from '@langchain/langgraph';
import { existsSync } from 'node:fs';
import { executeJobCommand, type JobExecutionOptions } from '../../src/jobs';

const [labDir, jobId, mode, point, behavior, releaseFile] = process.argv.slice(2);
const options: JobExecutionOptions = mode === 'memory' ? { checkpointer: { saver: new MemorySaver(), label: 'injected-test' } } : {};
options.hooks = { at: async at => {
  if (at !== point) return;
  if (behavior === 'crash') process.kill(process.pid, 'SIGKILL');
  if (behavior === 'hold') {
    console.log('READY');
    const deadline = Date.now() + 30000;
    while (!existsSync(releaseFile) && Date.now() < deadline) await Bun.sleep(20);
  }
} };
try {
  const result = await executeJobCommand(labDir, { type: 'work', ...(jobId === 'next' ? {} : { jobId }) }, options);
  console.log(`RESULT ${JSON.stringify(result)}`);
} catch (error) { console.log(`REFUSED ${(error as Error).message}`); }
