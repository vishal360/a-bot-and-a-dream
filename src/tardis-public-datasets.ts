/** Bounded, credential-free first-of-month downloads for Lighter BTC market 1. */
import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeFlushedFile } from './backup-verification';
import { assertSafePath } from './path-safety';

const ORIGIN = 'https://datasets.tardis.dev', WASABI = 'https://s3.us-east-1.wasabisys.com';
const TRADE_STORAGE = 'https://54db3e90f10150f96fcede7495185ab9.r2.cloudflarestorage.com';
const DAY_MS = 86_400_000;
const DATASETS = {
  derivative_ticker: { samples: 3, maximumBytes: 8 * 1024 * 1024, schema: 'algory-lighter-public-index-source-probe-v1' },
  book_snapshot_5: { samples: 3, maximumBytes: 64 * 1024 * 1024, schema: 'algory-lighter-btc-public-depth-snapshots-v1' },
  trades: { samples: 1, maximumBytes: 32 * 1024 * 1024, schema: 'algory-lighter-btc-public-trade-sample-v1' },
} as const;
type Dataset = keyof typeof DATASETS;
type RequestSample = (source: URL, init: RequestInit) => Promise<Response>;

async function retainSample(root: string, date: string, dataset: Dataset, request: RequestSample) {
  const source = new URL(`/v1/lighter/${dataset}/${date.replaceAll('-', '/')}/1.csv.gz`, ORIGIN);
  const signal = AbortSignal.timeout(120_000);
  let response = await request(source, { redirect: 'manual', signal });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    await response.body?.cancel();
    const storage = new URL(location ?? '', source);
    const wasabiPath = storage.origin === WASABI && storage.pathname === `/datasets.tardis.dev${source.pathname}`;
    const tradePath = dataset === 'trades' && storage.origin === TRADE_STORAGE && storage.pathname === `/datasets${source.pathname}`;
    if ((!wasabiPath && !tradePath) || storage.username || storage.password || storage.hash) {
      throw new Error(`Unexpected Tardis sample storage for ${date}`);
    }
    response = await request(storage, { redirect: 'error', signal });
  }
  if (!response.ok || !response.body || response.status !== 200) throw new Error(`Tardis ${dataset} ${date} returned HTTP ${response.status}`);
  const limit = DATASETS[dataset].maximumBytes;
  const reader = response.body.getReader(), hash = createHash('sha256');
  const file = `${date}.csv.gz`, path = assertSafePath(join(root, file), root);
  let bytes = 0, fd: number | undefined;
  const header: number[] = [];
  try {
    fd = openSync(path, 'wx');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error(`Tardis ${dataset} ${date} exceeds ${limit} bytes`);
      if (header.length < 2) header.push(...value.slice(0, 2 - header.length));
      hash.update(value);
      let written = 0;
      while (written < value.length) {
        const count = writeSync(fd, value, written, value.length - written);
        if (count <= 0) throw new Error(`Tardis ${dataset} file stopped writing`);
        written += count;
      }
    }
    if (header[0] !== 0x1f || header[1] !== 0x8b) throw new Error(`Tardis ${dataset} ${date} is not a gzip dataset`);
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
    await reader.cancel().catch(() => {});
  }
  return { file, url: source.toString(), status: response.status, bytes, sha256: hash.digest('hex') };
}

/** `single` retains one ticker day where the archive starts too late for the usual three; consumers must label it. */
export async function collectTardisPublicSamples(output: string, dates: readonly string[], dataset: Dataset, request: RequestSample = fetch,
  single = false) {
  if (single && dataset !== 'derivative_ticker') throw new Error('Only the derivative ticker inventory supports a single sample');
  const { schema } = DATASETS[dataset];
  const samples = single ? 1 : DATASETS[dataset].samples;
  if (!output || output.startsWith('--') || dates.length !== samples || new Set(dates).size !== samples || dates.some(date => {
    const start = Date.parse(`${date}T00:00:00.000Z`);
    return !/^\d{4}-(?:0[1-9]|1[0-2])-01$/.test(date) || !Number.isFinite(start) || start + DAY_MS > Date.now();
  })) throw new Error(`Expected a new output directory and ${samples} distinct completed YYYY-MM-01 date${samples === 1 ? '' : 's'}`);
  const directory = assertSafePath(resolve(output));
  mkdirSync(directory);
  const sorted = [...dates].sort();
  const finished = await Promise.allSettled(sorted.map(date => retainSample(directory, date, dataset, request)));
  const receipts = finished.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
  const manifest = Buffer.from(`${JSON.stringify({ schema, receipts }, null, 2)}\n`);
  writeFlushedFile(join(directory, 'sources.json'), manifest);
  return { directory, manifestSha256: createHash('sha256').update(manifest).digest('hex'), dates: sorted };
}
