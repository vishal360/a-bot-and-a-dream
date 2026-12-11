import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { LighterAcceptance } from '../../src/lighter-acceptance';
import { replayCapture } from '../../src/lighter-evidence';
import { lighterStreamUrl } from '../../src/lighter-stream';
import { AcceptanceProgress } from '../../scripts/lighter-acceptance-progress';
import { clockPolicy, evaluateLinuxClock, evaluateWindowsClock } from '../../scripts/lighter-acceptance-clock';
import { acceptanceSourceFiles, hashEvidenceFile, sha256, type EvidenceHash } from '../../scripts/lighter-acceptance-evidence';

export const market = { symbol: 'BTC', market_id: 1, supported_price_decimals: 2, supported_size_decimals: 5 };
export const wall = 1800000000000;
export const clockCommand = { exitCode: 0, stderr: '', stdout: [
  'Leap Indicator: 0(no warning)', 'Stratum: 2 (secondary reference)', 'Source: time.windows.com,0x9',
  'Time since Last Good Sync Time: 30s', 'Last Sync Error: 0 (Success)',
  'Phase Offset: 0.001s', 'Root Delay: 0.02s', 'Root Dispersion: 0.03s',
].join('\n') };

// chronyc -n -c tracking: provider NTP server, reference updated 30 s before each observation.
export const chronyLine = (observedAt: string) => ['A9FEA97B', '169.254.169.123', '3', (Date.parse(observedAt) / 1000 - 30).toFixed(9), '0.000004315',
  '-0.000003372', '0.000002759', '1.274', '-0.005', '0.161', '0.020000000', '0.001000000', '64.2', 'Normal'].join(',') + '\n';
export const clockRecord = (platform: 'win32' | 'linux', observedAt: string) => platform === 'linux'
  ? evaluateLinuxClock('linux', { exitCode: 0, stdout: chronyLine(observedAt), stderr: '' }, observedAt)
  : evaluateWindowsClock('win32', { ...clockCommand });

export async function fixture(duration = 60000, metadata = [market], captured = metadata, platform: 'win32' | 'linux' = 'win32',
  options: { directory?: string; startedAtMs?: number; sources?: EvidenceHash[] } = {}) {
  const dir = options.directory ?? mkdtempSync(join(tmpdir(), 'dream-acceptance-inspection-'));
  const anchor = options.startedAtMs ?? wall;
  const frames = metadata.flatMap(m => [
    { type: 'subscribed/order_book', channel: `order_book:${m.market_id}`, timestamp: anchor,
      order_book: { code: 0, nonce: 1, bids: [{ price: '100', size: '1' }], asks: [{ price: '101', size: '1' }] } },
    { type: 'subscribed/market_stats', channel: `market_stats:${m.market_id}`, timestamp: anchor,
      market_stats: { ...m, mark_price: '100', index_price: '100', last_trade_price: '100', funding_rate: '0', current_funding_rate: '0', funding_timestamp: anchor - 3600000 } },
  ]).map((f, i) => ({ sequence: i + 1, clock: { wall: anchor, mono: i }, raw: JSON.stringify(f) }));
  const manifest = { version: 1 as const, id: 'fixture', source: lighterStreamUrl, markets: captured, staleMs: 5000, marketStats: true,
    startedMs: anchor, endedMs: anchor, state: 'closed' as const, reason: 'Stopped', frames: frames.length,
    bytes: frames.reduce((n, f) => n + Buffer.byteLength(f.raw), 0) };
  const capture = { manifest, frames, sha256: sha256(JSON.stringify({ manifest, frames })) }, replay = replayCapture(capture);
  const a = new LighterAcceptance();
  for (let mono = 0; mono <= duration; mono += 1000) a.sample({ wall: anchor + mono, mono, healthy: true,
    recordingFailures: 0, accepted: mono + 1, tradeFrames: mono + 1, disconnects: 0 });
  const report: Record<string, any> = { ...a.report(duration, [{ id: 'fixture', snapshotRooted: true, statsCovered: true, frames: frames.length, stateSha256: replay.stateSha256, error: null }],
    metadata.map(m => ({ marketId: m.market_id, tradesObserved: true }))), metadata, metadataResolved: true,
    observation: { startedMono: 0, endedMono: duration }, endedAt: new Date(anchor + duration).toISOString(),
    metadataSource: 'https://mainnet.zklighter.elliot.ai/api/v1/orderBookDetails', sourcesStable: true,
    sources: options.sources ?? acceptanceSourceFiles.map(file => ({ file, bytes: 1, sha256: 'a'.repeat(64) })),
    clocks: Array.from({ length: Math.ceil(duration / clockPolicy.recheckMs) + 1 }, (_, i) => {
      const observedMono = Math.min(i * clockPolicy.recheckMs, duration), observedAt = new Date(anchor + observedMono).toISOString();
      return { ...clockRecord(platform, observedAt), observedMono,
        phase: i === 0 ? 'starting' : observedMono === duration ? 'finalizing' : 'observing', observedAt };
    }) };
  if (platform === 'linux') report.runtime = { bun: Bun.version, platform: 'linux', arch: 'x64' };
  await Bun.write(join(dir, 'fixture.json'), JSON.stringify(capture));
  await Bun.write(join(dir, 'metadata.json'), JSON.stringify({ code: 200, order_book_details: metadata.map(m => ({ ...m, status: 'active', market_type: 'perp' })) }));
  report.artifacts = await Promise.all(['fixture.json', 'metadata.json'].map(file => hashEvidenceFile(dir, file)));
  const progress = new AcceptanceProgress(pathToFileURL(`${dir}/`), { startedAt: new Date(anchor).toISOString(), pid: 123, requestedSeconds: duration / 1000, symbols: metadata.map(m => m.symbol) });
  const publish = () => progress.finish(report as any);
  await publish();
  return { dir, report, publish, close: () => rmSync(dir, { recursive: true, force: true }) };
}
