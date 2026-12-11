/** Test preload: park a real jobs CLI before it opens the workspace. */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import '../../src/jobs';

const gate = process.env.ALGORY_SUBMIT_GATE;
if (!gate) throw new Error('Missing test gate directory');
writeFileSync(join(gate, process.pid + '.ready'), '', { flag: 'wx' });
const deadline = Date.now() + 15_000;
while (!existsSync(join(gate, 'release'))) {
  if (Date.now() >= deadline) throw new Error('Submit race gate timed out');
  await Bun.sleep(1);
}
