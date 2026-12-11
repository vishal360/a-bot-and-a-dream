import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { btcPaperAccountContext, readFleetReleaseRecord } from '../src/fleet-btc-deployment';
import { PaperReleaseRecords } from '../src/paper-release-records';
import { makePaperReleaseRecordFixture } from './fixtures/paper-release-records';
import type { FleetPaper } from '../src/fleet';

test('Fleet reads only historically verified selection and expiry and forgets a parked selection', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'fleet-btc-status-'));
  const path = join(root, 'paper-release-records.sqlite');
  try {
    expect(readFleetReleaseRecord(path)).toMatchObject({ state: 'absent', selected: null });
    expect(existsSync(path)).toBe(false);
    PaperReleaseRecords.initialize(path);
    expect(readFleetReleaseRecord(path)).toMatchObject({ state: 'parked', receiptSha256: null, selected: null });
    const fixture = makePaperReleaseRecordFixture();
    const now = fixture.chain.now.genesis;
    const journal = PaperReleaseRecords.open(path, { clock: () => now });
    try {
      const request = fixture.stage(fixture.chain.genesis, now, 'fleet-fixture', null);
      const row = journal.stage(request);
      expect(readFleetReleaseRecord(path)).toMatchObject({ state: 'staged', receiptSha256: row.sha256,
        selected: { manifestSha256: request.manifestSha256, expiresAt: expect.any(String) } });
      journal.park({ actionId: 'park-fixture', expectedReceiptSha256: row.sha256 });
      expect(readFleetReleaseRecord(path)).toMatchObject({ state: 'parked', selected: null, reason: 'operator-park' });
    } finally { journal.close(); }
    writeFileSync(path, 'invalid fixture');
    expect(readFleetReleaseRecord(path)).toMatchObject({ state: 'unavailable', receiptSha256: null, selected: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shared account projection separates BTC inventory, reservations and local protection from session attribution', () => {
  const position = { symbol: 'BTC-USD', quantity: -0.5, mark: 200, stale: false };
  const snapshot = { analytics: { positions: [position] }, protections: { BTC: { status: 'armed', trigger: 'stop-loss', lastError: 'Partial exit' } },
    orderManagement: { reservations: [{ symbol: 'ETH', notionalMicros: '999' }, { symbol: 'BTC', notionalMicros: '1230000' }] } };
  const project = () => btcPaperAccountContext(snapshot as unknown as ReturnType<FleetPaper['status']>);
  expect(project()).toMatchObject({ quantity: -0.5, markedUsd: 100, reservedUsd: 1.23, protectionStatus: 'armed',
    protectionTrigger: 'stop-loss', protectionError: 'Partial exit' });
  position.stale = true;
  expect(project()).toMatchObject({ markedUsd: null, staleMark: true, quantity: -0.5 });
  snapshot.analytics.positions = [];
  expect(project()).toMatchObject({ quantity: 0, markedUsd: 0, reservedUsd: 1.23 });
  expect(btcPaperAccountContext(null)).toBeNull();
});
