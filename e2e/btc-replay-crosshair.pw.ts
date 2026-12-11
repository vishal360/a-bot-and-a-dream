import { expect, test } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import type { BtcResearchReplay } from '../src/btc-research-replay';

let server: ViteDevServer;
test.beforeAll(async () => {
  server = await createServer({ server: { host: '127.0.0.1', watch: null }, optimizeDeps: { entries: ['e2e/fixtures/btc-replay.html'] }, logLevel: 'error' });
  await server.listen();
});
test.afterAll(async () => { await server?.close(); });

test('BTC replay crosshair distinguishes a candle gap from the latest retained bar', async ({ page }) => {
  const fromMs = Date.parse('2026-01-01T00:00:00Z'), intervalMs = 300_000;
  const dayMs = 86_400_000, exitMs = fromMs + dayMs / 2;
  const clocks = { receiptGaps: 0, publicationBreaches: 0 };
  const replay: BtcResearchReplay = {
    status: 'verified-record', symbol: 'BTC', marketId: 1, venue: 'Lighter', executionQualified: false,
    fromMs, toMs: fromMs + dayMs, intervalMs, days: ['2026-01-01'], scheduled: 288, officialCovered: 288, events: [],
    candles: [
      ...Array.from({ length: 72 }, (_, i) => ({ timeMs: fromMs + i * intervalMs, open: 90, high: 92, low: 88, close: 91 })),
      { timeMs: fromMs + 287 * intervalMs, open: 100, high: 102, low: 98, close: 101 },
    ],
    exits: [{ timeMs: exitMs, reconstructedReference: false, delayedOffsetNs: null }],
    holding: { entryMs: exitMs - 1_800_000, exitMs, exactStates: 1, sharedStates: 1, independentSameRoot: true,
      alternate: clocks, independent: clocks },
    evidence: { candles: 'fixture', coverage: 'fixture', exits: 'fixture', holding: 'fixture' },
  };
  await page.route('**/api/research/btc-replay', route => route.fulfill({ json: replay }));
  await page.goto(server.resolvedUrls!.local[0] + 'e2e/fixtures/btc-replay.html');
  await page.getByText('BTC evidence replay', { exact: true }).click();
  const chart = page.getByRole('img', { name: /Lighter BTC candle chart/ });
  const readout = page.locator('.btc-replay-ohlc');
  await expect(chart).toHaveAttribute('data-chart-state', 'ready');
  await expect(readout).toContainText('23:55 UTC');
  await expect(readout).toContainText('C 101');
  const bounds = await chart.boundingBox();
  if (!bounds) throw new Error('Missing candle chart pane');
  await chart.hover({ position: { x: bounds.width / 8, y: bounds.height / 2 } });
  await expect(readout).toContainText('C 91');
  await chart.hover(); // Midday is inside the gap between the morning bars and 23:55.
  await expect(readout).toContainText('No retained candle');
  await expect(readout).toHaveText(/^\d{2}:\d{2} UTCNo retained candle$/);
  await page.getByText('Replay date (UTC)', { exact: true }).hover();
  await expect(readout).toContainText('23:55 UTC');
  await expect(readout).toContainText('C 101');
});
