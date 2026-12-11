import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readBtcDatasetCatalog } from '../src/btc-dataset-catalog';

test('catalog separates pinned screening data, archive evidence, failed target windows and unavailable files', () => {
  const root = mkdtempSync(join(tmpdir(), 'algory-datasets-'));
  const pin = (path: string, value: object) => {
    const bytes = JSON.stringify(value);
    writeFileSync(join(root, path), bytes);
    return { path, sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex') };
  };
  const label = { title: 'Fixture', source: 'Fixture source', cadence: 'Event-driven' };
  const digest = 'a'.repeat(64), fromMs = 1788048000000, toMs = fromMs + 3600000;
  try {
    const candle = pin('candle.json', { version: 'lighter-candles-bundle/v1', status: 'sealed', market: { marketId: 1, symbol: 'BTC' },
      allExpectedPresent: true, counts: { missingBuckets: 0 }, range: { fromMs, toMs }, bundleSha256: digest });
    const audit = pin('audit.json', { version: 'archive-audit/v1', span: { observedFirstFrameMs: fromMs, observedLastFrameMs: toMs },
      coverage: [{ identity: 'BTC:1:p1:s5', gaps: { bookAndStats: { count: 2 } }, bars: { '1h': { bookAndStats: { qualified: 2 } },
        '1m': { longestWithinOneRunBookAndStats: { qualified: 61 } } } }], reportSha256: digest });
    const probe = pin('probe.json', { schema: 'algory-btc-archive-probe-v1', state: 'failed', replay: { digest },
      targetStartMs: toMs, targetEndMs: toMs + 3600000, venueFundingVerified: false, executionEnabled: false, automationAuthorized: false });
    const passed = pin('passed.json', { schema: 'algory-btc-archive-probe-v1', state: 'verified', replay: { digest },
      targetStartMs: fromMs, targetEndMs: toMs, venueFundingVerified: false, executionEnabled: false, automationAuthorized: false });
    const anchors = [
      { ...label, ...candle, kind: 'screening' }, { ...label, ...audit, kind: 'execution-archive' },
      { ...label, ...probe, kind: 'capture-probe', tapeAudit: audit },
      { ...label, ...probe, kind: 'capture-probe', tapeAudit: { ...audit, sha256: '0'.repeat(64) } },
      { ...label, ...candle, kind: 'screening', path: 'missing.json' }, { ...label, ...candle, kind: 'screening', path: '../forbidden.json' },
      { ...label, ...passed, kind: 'capture-probe', tapeAudit: audit },
    ] as const;
    const result = readBtcDatasetCatalog(root, anchors).entries;
    expect(result.map(row => row.status)).toEqual(['verified-record', 'verified-record', 'verified-record', 'invalid', 'missing', 'invalid', 'verified-record']);
    expect(result[0].facts).toEqual({ fromMs, toMs, gaps: 0, digest });
    expect(result[1].facts).toMatchObject({ gaps: 2, completeHours: 2, longestRunMinutes: 61 });
    expect(result[2].facts).toMatchObject({ fromMs, toMs, outcome: 'failed', targetFromMs: toMs });
    expect(result[6]).toMatchObject({ facts: { outcome: 'verified', targetFromMs: fromMs, targetToMs: toMs }, executionQualified: false });
    expect(result.every(row => !row.executionQualified)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('candle.json');
    writeFileSync(join(root, 'candle.json'), 'tampered');
    expect(readBtcDatasetCatalog(root, anchors).entries[0]).toMatchObject({ status: 'invalid', facts: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('published evidence verifies without access to machine-local capture files', () => {
  const { entries } = readBtcDatasetCatalog(resolve(import.meta.dir, '../data'));
  expect(entries).toHaveLength(8);
  expect(entries.every(entry => entry.status === 'verified-record' && !entry.executionQualified)).toBe(true);
  expect(entries.find(entry => entry.title === 'BTC December 4 Azure exact-hour pass')).toMatchObject({
    facts: { outcome: 'verified', completeHours: 1, gaps: 0 },
  });
});
