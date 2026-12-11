/** Pause synchronously after the selected filesystem operation succeeds. */
import { mock } from 'bun:test';
import * as fs from 'node:fs';
import { basename, dirname, join } from 'node:path';

const gate = process.env.ALGORY_INIT_GATE;
if (!gate) throw new Error('Missing initialization gate directory');
const workspaceParent = gate;
const workspace = join(gate, 'ws');
const real = { ...fs };
const published = process.env.ALGORY_INIT_GATE_PHASE === 'published';
function pause(details: { pid: number; path: string; size: number; source?: string }) {
  real.writeFileSync(join(workspaceParent, 'creating.json'), JSON.stringify(details));
  real.renameSync(join(workspaceParent, 'creating.json'), join(workspaceParent, 'ready.json'));
  const deadline = Date.now() + 30_000;
  while (!real.existsSync(join(workspaceParent, 'release'))) {
    if (Date.now() >= deadline) throw new Error('Initialization gate timed out');
    Bun.sleepSync(5);
  }
}
mock.module('node:fs', () => ({
  ...real,
  renameSync(...args: Parameters<typeof fs.renameSync>) {
    real.renameSync(...args);
    const [source, path] = args;
    if (published && path === join(workspace, 'jobs.sqlite') && typeof source === 'string') {
      pause({ pid: process.pid, path, source, size: real.lstatSync(path).size });
    }
  },
  writeFileSync(...args: Parameters<typeof fs.writeFileSync>) {
    real.writeFileSync(...args);
    const [path, , options] = args;
    if (published || typeof path !== 'string' || basename(path) !== 'jobs.sqlite' ||
        !(dirname(path) === workspace || dirname(dirname(path)) === workspace) ||
        !options || typeof options !== 'object' || options.flag !== 'wx') return;

    const size = real.lstatSync(path).size;
    if (size !== 0) throw new Error('Expected newly created jobs.sqlite to be empty');
    pause({ pid: process.pid, path, size });
  },
}));
