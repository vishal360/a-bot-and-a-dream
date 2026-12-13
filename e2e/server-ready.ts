import { expect, test } from '@playwright/test';
import type { ChildProcess } from 'node:child_process';

export const SERVER_READY_TIMEOUT_MS = 30_000;

/** Windows mobile-edge runs 49050523057 and 49052480015 exceeded the default 5 s poll.
 * Give each server start its own budget. We deliberately avoid test retries so failures stay visible.
 */
export async function waitForHealth(base: string | (() => string | null), child?: ChildProcess) {
  test.info().setTimeout(test.info().timeout + SERVER_READY_TIMEOUT_MS);
  const probe = async () => {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      throw new Error(`server exited before ready (code ${child.exitCode}, signal ${child.signalCode})`);
    }
    const address = typeof base === 'string' ? base : base();
    if (!address) return 0;
    try { return (await fetch(new URL('/api/health', address))).status; } catch { return 0; }
  };
  const origin = typeof base === 'string' ? new URL(base).origin : 'the port announced at startup';
  await expect.poll(probe, {
    timeout: SERVER_READY_TIMEOUT_MS, intervals: [100, 250, 500, 1000],
    message: `server at ${origin} did not answer /api/health with 200 within 30 s`,
  }).toBe(200);
}
