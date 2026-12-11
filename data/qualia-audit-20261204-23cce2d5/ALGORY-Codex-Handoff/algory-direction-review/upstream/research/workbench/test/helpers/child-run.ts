/** Test child process: runs the REAL workbench code against a workspace and can stop at a crash
 *  point (SIGKILL, no cleanup) or hold the run lease there. Not part of the CLI.
 *  argv: <labDir> <runName> <hypothesis> <seed> <memory|sqlite> <crashPoint|none> <holdMs> */
import { MemorySaver } from '@langchain/langgraph';
import { Workspace } from '../../src/workspace';
import { runWorkbench, type CrashPoint, type WorkbenchOptions } from '../../src/workflow';
import { buildHypothesis } from '../../src/hypothesis';

const [labDir, runName, hypothesisName, seed, mode, crashAt, holdMs] = process.argv.slice(2);
const ws = Workspace.open(labDir);
const options: WorkbenchOptions = mode === 'memory' ? { checkpointer: { saver: new MemorySaver(), label: 'injected-test' } } : {};
options.hooks = { at: async (point: CrashPoint) => {
  if (point !== crashAt) return;
  if (Number(holdMs) > 0) { console.log('READY'); await Bun.sleep(Number(holdMs)); return; }
  process.kill(process.pid, 'SIGKILL');
} };
try {
  const report = await runWorkbench(ws, runName, { hypothesis: buildHypothesis({ name: hypothesisName, seed: Number(seed) }) }, options);
  console.log(`REPORT ${JSON.stringify(report)}`);
} catch (error) { console.log(`REFUSED ${(error as Error).message}`); }
finally { ws.close(); }
