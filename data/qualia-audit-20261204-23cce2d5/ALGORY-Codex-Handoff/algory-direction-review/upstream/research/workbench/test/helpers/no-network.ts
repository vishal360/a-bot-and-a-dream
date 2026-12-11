/** Preload for child processes: any network attempt is recorded and refused. */
import { appendFileSync } from 'node:fs';
const marker = process.env.WORKBENCH_NETWORK_MARKER;
const record = (what: string) => { if (marker) appendFileSync(marker, `${what}\n`); throw new Error(`Network forbidden in the workbench fixture: ${what}`); };
globalThis.fetch = Object.assign(async (input: unknown) => record(`fetch ${String(input).slice(0, 80)}`), {
  preconnect: (url: URL | string) => record(`preconnect ${String(url).slice(0, 80)}`),
});
(globalThis as any).WebSocket = class { constructor(url: unknown) { record(`websocket ${String(url).slice(0, 80)}`); } };
(Bun as any).connect = async () => record('Bun.connect');
