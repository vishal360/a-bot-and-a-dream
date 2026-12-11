/** Pause a real missing-file lookup before assertSafePath inspects the parent. */
import { mock } from 'bun:test';
import * as fs from 'node:fs';
import { join } from 'node:path';

const gate = process.env.ALGORY_SUBMIT_GATE;
const target = process.env.ALGORY_GATE_TARGET;
if (!gate || !target) throw new Error('Missing path validation gate configuration');

const real = { ...fs };
let paused = false;
mock.module('node:fs', () => ({
  ...real,
  lstatSync(...args: Parameters<typeof fs.lstatSync>) {
    try {
      return real.lstatSync(...args);
    } catch (error) {
      const stack = (error as Error).stack ?? '';
      if (!paused && args[0] === target && (error as NodeJS.ErrnoException).code === 'ENOENT' &&
          stack.includes('at assertSafePath (')) {
        paused = true;
        real.writeFileSync(join(gate, process.pid + '.ready'), stack, { flag: 'wx' });
        const deadline = Date.now() + 30_000;
        while (!real.existsSync(join(gate, 'release'))) {
          if (Date.now() >= deadline) throw new Error('Path validation gate timed out');
          Bun.sleepSync(5);
        }
      }
      throw error;
    }
  },
}));
