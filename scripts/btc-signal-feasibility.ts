/** Publish the fixed plan before counting opportunities. The CLI has no scoring or registry path. */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { BTC_FEASIBILITY_CANDLE_LIMIT, BTC_SIGNAL_FEASIBILITY_PLAN, evaluateBtcSignalFeasibility } from '../src/btc-signal-feasibility';
import { assertSafePath } from '../src/path-safety';
import { researchHash } from '../src/research-lab';
import { engineIdentity } from '../src/research-trials';

const usage = 'Usage: bun scripts/btc-signal-feasibility.ts plan | run <verified-klines.json> <pinned-plan-sha256>';
const ENTRY = 'scripts/btc-signal-feasibility.ts';

function plan() {
  const body = { ...BTC_SIGNAL_FEASIBILITY_PLAN, engine: engineIdentity(resolve(import.meta.dir, '..'), [ENTRY]) };
  return { ...body, planSha256: researchHash(body) };
}

function readCandles(path: string) {
  const fd = openSync(assertSafePath(path), 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > BTC_FEASIBILITY_CANDLE_LIMIT) throw new Error('Expected a bounded ordinary candle file');
    const data = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < data.length) {
      const count = readSync(fd, data, length, data.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== info.size) throw new Error('Candle size changed during read');
    return data.subarray(0, length);
  } finally { closeSync(fd); }
}

if (import.meta.main) {
  const [command, path, expected, ...extra] = Bun.argv.slice(2);
  try {
    let result;
    if (command === '--help' && path === undefined) result = usage;
    else if (command === 'plan' && path === undefined) result = plan();
    else if (command === 'run' && path && /^[a-f0-9]{64}$/.test(expected ?? '') && !extra.length) {
      const { planSha256 } = plan();
      if (planSha256 !== expected) throw new Error('Current feasibility plan or engine differs from the frozen digest');
      result = evaluateBtcSignalFeasibility(readCandles(path), planSha256);
    } else throw new Error(usage);
    console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
