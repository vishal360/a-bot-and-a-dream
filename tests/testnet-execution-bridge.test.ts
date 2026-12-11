import { withLoopbackS3 } from './fixtures/loopback-s3';
import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLighterTestnetBridge } from '../src/testnet-execution-bridge';
import { DbBackup } from '../src/backup';
import { createManifest, restoreCheck, verifyBackup, writeManifest, type IntegrityManifest } from '../src/backup-verification';
import { withRcloneBackupReadback, type RcloneCommand } from '../src/rclone-verification';
import { DecisionJournal } from '../src/journal';
import { Store } from '../src/store';
import { ExecutionCoordinator } from '../src/execution-coordinator';
import type { TestnetAdapterOptions } from '../src/lighter-testnet-adapter';
const binding = { environment: 'testnet' as const, chainId: '300', accountId: '7', apiKeyId: '4', generation: 'fixture' };
function harness(reply: object = { code: 200, tx_hash: 'fixture-hash' }) {
  const calls: any[] = [], requests: any[] = [];
  const options: TestnetAdapterOptions = { sessionOptIn: true, environment: 'testnet', chainId: 300,
    accountIndex: 7, keyIndex: 4, privateKey: 'fake-key', signer: {
      CreateClient: () => ({}), SignCreateOrder: (...args) => { calls.push(args); return { txType: 14, txInfo: 'fixture-only' }; }, SignCancelOrder: () => ({})
    }, request: (async (url: any, init: any) => { requests.push({ url, init }); return new Response(JSON.stringify(reply)); }) as typeof fetch };
  return { options, calls, requests };
}
test('bridge binds testnet account/key/chain and converts scaled integers exactly into IOC signer fields', async () => {
  const h = harness(); let checks = 0;
  const bridge = createLighterTestnetBridge(binding, h.options, { BTC: { market_id: 4096, size_decimals: 5, price_decimals: 1 } });
  const result = await bridge.send({ order: { binding, symbol: 'BTC', quantity: 1234, worstPrice: 5000123, side: 'buy', reduceOnly: false } as any,
    nonce: 9, fence: 1, leaseOwner: 'fixture', assertCurrentLease: () => { checks++; } });
  expect(result).toEqual({ accepted: true, transactionId: 'fixture-hash' });
  expect(h.calls[0].slice(0, 10)).toEqual([4096, 9, 1234, 5000123, 0, 0, 0, 0, 0, 0]);
  expect(checks).toBeGreaterThanOrEqual(3);
  expect(h.requests[0].url).toBe('https://api.testnet.lighter.xyz/api/v1/sendTx');
});
test('bridge refuses the mainnet BTC id, swapped symbol, or changed BTC signing scales', () => {
  const h = harness();
  for (const [symbol, market] of [
    ['BTC', { market_id: 1, size_decimals: 5, price_decimals: 1 }],
    ['BTC', { market_id: 4096, size_decimals: 4, price_decimals: 2 }],
    ['ETH', { market_id: 4096, size_decimals: 5, price_decimals: 1 }],
  ] as const) {
    expect(() => createLighterTestnetBridge(binding, h.options, { [symbol]: market })).toThrow('BTC market binding');
  }
  expect(h.calls).toHaveLength(0);
  expect(h.requests).toHaveLength(0);
});

test('bridge rejects mainnet, account mismatch and stale lease without dispatch', async () => {
  const h = harness();
  expect(() => createLighterTestnetBridge({ ...binding, chainId: '304' }, h.options, {})).toThrow('binding');
  expect(() => createLighterTestnetBridge(binding, h.options, {
    BTC: { market_id: 4096, size_decimals: 5, price_decimals: 1 }, ETH: { market_id: 2, size_decimals: 2, price_decimals: 2 }
  })).toThrow('Mixed market product scales');
  const bridge = createLighterTestnetBridge(binding, h.options, { BTC: { market_id: 4096, size_decimals: 5, price_decimals: 1 } });
  await expect(bridge.send({ order: { binding, symbol: 'BTC', quantity: 1, worstPrice: 1 } as any, nonce: 1, fence: 1, leaseOwner: 'fixture', assertCurrentLease: () => { throw new Error('lost fence'); } })).rejects.toThrow('lost fence');
  expect(h.requests).toHaveLength(0); expect(h.calls).toHaveLength(0);
});

test('coordinator through the testnet bridge refuses HTTP dispatch when revocation arrives during signing', async () => {
  const h = harness();
  const sign = h.options.signer.SignCreateOrder;
  h.options.signer.SignCreateOrder = (...args) => {
    const signed = sign(...args);
    coordinator.revokeSession();
    return signed;
  };
  const bridge = createLighterTestnetBridge(binding, h.options, { BTC: { market_id: 4096, size_decimals: 5, price_decimals: 1 } });
  const coordinator = new ExecutionCoordinator(':memory:', binding,
    { maxNotional: 1000, maxTotalNotional: 2000, maxPendingOrders: 3, snapshotMaxAgeMs: 1000, leaseTtlMs: 100 },
    bridge, () => 10000);
  try {
    coordinator.reconcileAccount({ ...binding, verified: true, sequence: 1, observedAt: 10000, nextNonce: 40,
      equity: 1000, available: 800, grossNotional: 0, positions: {},
      dailyLoss: { day: '1970-01-01', startEquity: 1000, netCashFlow: 0 } });
    coordinator.authorizeSession(binding);
    coordinator.prepare({ clientId: 'order', symbol: 'BTC', side: 'buy', quantity: 5, worstPrice: 10, margin: 20, reduceOnly: false });
    expect(await coordinator.submit('order')).toMatchObject({ state: 'unknown', nonce: 40, reservedNotional: 50, reservedMargin: 20 });
    expect(h.calls).toHaveLength(1);
    expect(h.requests).toHaveLength(0);
    expect((await coordinator.submit('order')).state).toBe('unknown');
    expect(h.calls).toHaveLength(1);
  } finally { coordinator.close(); }
});

test('pre-application rejection survives restart without resending or skipping the unconsumed nonce', async () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'rejected-nonce-'));
  const file = join(dir, 'coordinator.sqlite');
  const market = { BTC: { market_id: 4096, size_decimals: 5, price_decimals: 1 } };
  const limits = { maxNotional: 1000, maxTotalNotional: 2000, maxPendingOrders: 3, snapshotMaxAgeMs: 1000, leaseTtlMs: 100 };
  const snapshot = { ...binding, verified: true as const, sequence: 1, observedAt: 10000, nextNonce: 40,
    equity: 1000, available: 800, grossNotional: 100, positions: { BTC: 10 },
    dailyLoss: { day: '1970-01-01', startEquity: 1000, netCashFlow: 0 } };
  const order = { clientId: 'original', symbol: 'BTC', side: 'buy' as const, quantity: 5, worstPrice: 10, margin: 20, reduceOnly: false };
  const held = { state: 'unknown', nonce: 40, filledQuantity: 0, reservedMargin: 20, reservedNotional: 50 };
  try {
    // HTTP succeeds, but the simulated API refuses the transaction before application.
    const rejected = harness({ code: 21111, message: 'fixture: rejected before application' });
    const first = new ExecutionCoordinator(file, binding, limits, createLighterTestnetBridge(binding, rejected.options, market), () => 10000);
    try {
      first.reconcileAccount(snapshot);
      first.authorizeSession(binding);
      first.prepare(order);
      expect(await first.submit(order.clientId)).toMatchObject(held);
      expect(rejected.calls.map(args => args[16])).toEqual([40]);
      expect(rejected.requests.map(r => [r.init.method, r.url])).toEqual([['POST', 'https://api.testnet.lighter.xyz/api/v1/sendTx']]);
    } finally { first.close(); }

    const fresh = harness();
    const restarted = new ExecutionCoordinator(file, binding, limits, createLighterTestnetBridge(binding, fresh.options, market), () => 10001);
    try {
      restarted.reconcileAccount({ ...snapshot, sequence: 2, observedAt: 10001 });
      restarted.authorizeSession(binding);
      expect(await restarted.submit(order.clientId)).toMatchObject(held);
      // A bounded reduction can be prepared despite the unknown opening: exercise the nonce fence itself.
      restarted.prepare({ ...order, clientId: 'exit', side: 'sell', reduceOnly: true });
      await expect(restarted.submit('exit')).rejects.toThrow('next nonce has not advanced');
      expect(restarted.get('exit')).toMatchObject({ state: 'prepared', nonce: null });
      expect(restarted.get(order.clientId)).toMatchObject(held);
      expect(fresh.calls).toHaveLength(0);
      expect(fresh.requests).toHaveLength(0);
    } finally { restarted.close(); }

    const audit = new Database(file, { readonly: true });
    try {
      expect(audit.query('SELECT client_id,nonce FROM oms_nonces').all()).toEqual([{ client_id: 'original', nonce: 40 }]);
      expect(audit.query('SELECT nonce FROM oms_highwater').all()).toEqual([{ nonce: 40 }]);
    } finally { audit.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const matching of [false, true]) {
  test(`applied unfilled IOC after restart: ${matching ? 'matching cancellation releases reservation' : 'wrong transaction keeps reservation'}`, async () => {
    const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'unfilled-ioc-'));
    const file = join(dir, 'coordinator.sqlite');
    const market = { BTC: { market_id: 4096, size_decimals: 5, price_decimals: 1 } };
    const limits = { maxNotional: 1000, maxTotalNotional: 2000, maxPendingOrders: 3, snapshotMaxAgeMs: 1000, leaseTtlMs: 100 };
    const snapshot = { ...binding, verified: true as const, sequence: 1, observedAt: 10000, nextNonce: 40,
      equity: 1000, available: 800, grossNotional: 0, positions: {},
      dailyLoss: { day: '1970-01-01', startEquity: 1000, netCashFlow: 0 } };
    const held = { state: 'acknowledged', transactionId: 'fixture-hash', nonce: 40, filledQuantity: 0, reservedMargin: 20, reservedNotional: 50 };
    try {
      const accepted = harness();
      const first = new ExecutionCoordinator(file, binding, limits, createLighterTestnetBridge(binding, accepted.options, market), () => 10000);
      try {
        first.reconcileAccount(snapshot);
        first.authorizeSession(binding);
        first.prepare({ clientId: 'ioc', symbol: 'BTC', side: 'buy', reduceOnly: false, quantity: 5, worstPrice: 10, margin: 20 });
        expect(await first.submit('ioc')).toMatchObject(held);
        expect(accepted.calls.map(args => [args[6], args[16]])).toEqual([[0, 40]]); // IOC, nonce 40
        expect(accepted.requests).toHaveLength(1);
      } finally { first.close(); }

      // Simulated matching engine consumed 40, but execution did not change the account position.
      const after = { ...snapshot, sequence: 2, observedAt: 10001, nextNonce: 41 };
      const fresh = harness();
      const restarted = new ExecutionCoordinator(file, binding, limits, createLighterTestnetBridge(binding, fresh.options, market), () => 10001);
      try {
        restarted.reconcileAccount(after);
        restarted.authorizeSession(binding);
        expect(await restarted.submit('ioc')).toMatchObject(held);
        const cancellation = { ...binding, verified: true as const, clientId: 'ioc', nonce: 40, venueOrderId: 'venue-ioc',
          evidenceId: 'terminal-cancel', kind: 'canceled' as const, observedAt: 10001, fills: [],
          transactionId: matching ? 'fixture-hash' : 'different-hash' };
        if (matching) {
          const settled = restarted.reconcileOrder(cancellation, after);
          expect(settled).toMatchObject({ state: 'canceled', nonce: 40, venueOrderId: 'venue-ioc', transactionId: 'fixture-hash',
            filledQuantity: 0, reservedMargin: 0, reservedNotional: 0 });
          expect(restarted.reconcileOrder(cancellation, after)).toEqual(settled);
          expect(await restarted.submit('ioc')).toEqual(settled);
        } else {
          expect(() => restarted.reconcileOrder(cancellation, after)).toThrow('Contradictory');
          expect(await restarted.submit('ioc')).toMatchObject(held);
          expect(restarted.get('ioc')?.conflict).toBeTruthy();
        }
        expect(fresh.calls).toHaveLength(0);
        expect(fresh.requests).toHaveLength(0);
      } finally { restarted.close(); }

      const audit = new Database(file, { readonly: true });
      try {
        expect(audit.query('SELECT client_id,nonce FROM oms_nonces').all()).toEqual([{ client_id: 'ioc', nonce: 40 }]);
        expect(audit.query('SELECT fill_id FROM oms_fills').all()).toEqual([]);
        expect(audit.query('SELECT evidence_id FROM oms_evidence').all()).toEqual(matching ? [{ evidence_id: 'terminal-cancel' }] : []);
      } finally { audit.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

for (const timing of ['before claim', 'before signing', 'during signing', 'different key'] as const) {
  test(`shared reported nonce: ${timing}`, async () => {
    const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'shared-reported-nonce-'));
    const file = join(dir, 'coordinator.sqlite');
    const h = harness(), peer = harness();
    const markets = { BTC: { market_id: 4096, size_decimals: 5, price_decimals: 1 } };
    const limits = { maxNotional: 1000, maxTotalNotional: 2000, maxPendingOrders: 3, snapshotMaxAgeMs: 1000, leaseTtlMs: 100 };
    const initial = { ...binding, verified: true as const, sequence: 1, observedAt: 10000, nextNonce: 40,
      equity: 1000, available: 800, grossNotional: 0, positions: {},
      dailyLoss: { day: '1970-01-01', startEquity: 1000, netCashFlow: 0 } };
    const peerKey = timing === 'different key' ? 5 : 4;
    const peerBinding = { ...binding, apiKeyId: String(peerKey) };
    const updated = { ...initial, ...peerBinding, nextNonce: 41 };
    const observer = new ExecutionCoordinator(file, peerBinding, limits,
      createLighterTestnetBridge(peerBinding, { ...peer.options, keyIndex: peerKey }, markets), () => 10000);
    const reportAdvance = () => observer.reconcileAccount(updated);
    const sign = h.options.signer.SignCreateOrder;
    h.options.signer.SignCreateOrder = (...args) => {
      const signed = sign(...args);
      if (timing === 'during signing') reportAdvance();
      return signed;
    };
    const bridge = createLighterTestnetBridge(binding, h.options, markets);
    const sender = new ExecutionCoordinator(file, binding, limits, { send(request) {
      if (timing === 'before signing') reportAdvance();
      return bridge.send(request);
    } }, () => 10000);
    try {
      observer.reconcileAccount({ ...initial, ...peerBinding });
      sender.reconcileAccount(initial);
      sender.authorizeSession(binding);
      sender.prepare({ clientId: 'open', symbol: 'BTC', side: 'buy', quantity: 5, worstPrice: 10, margin: 20, reduceOnly: false });

      if (timing === 'before claim') {
        reportAdvance();
        await expect(sender.submit('open')).rejects.toThrow('nonce');
        expect(sender.get('open')).toMatchObject({ state: 'prepared', nonce: null });
        expect(h.calls).toHaveLength(0);
        expect(h.requests).toHaveLength(0);
        expect(() => sender.reconcileAccount(initial)).toThrow('nonce');
        sender.reconcileAccount(updated);
        expect(await sender.submit('open')).toMatchObject({ state: 'acknowledged', nonce: 41 });
        expect(h.calls.map(args => args[16])).toEqual([41]);
        expect(h.requests).toHaveLength(1);
      } else if (timing === 'different key') {
        reportAdvance();
        expect(await sender.submit('open')).toMatchObject({ state: 'acknowledged', nonce: 40 });
        expect(h.calls.map(args => args[16])).toEqual([40]);
        expect(h.requests).toHaveLength(1);
      } else {
        expect(await sender.submit('open')).toMatchObject({ state: 'unknown', nonce: 40, reservedMargin: 20, reservedNotional: 50 });
        expect(h.calls.map(args => args[16])).toEqual(timing === 'before signing' ? [] : [40]);
        expect(h.requests).toHaveLength(0);
        expect((await sender.submit('open')).state).toBe('unknown');
        expect(h.requests).toHaveLength(0);
      }
      expect(peer.calls).toHaveLength(0);
      expect(peer.requests).toHaveLength(0);
    } finally {
      sender.close();
      observer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('coordinator backup restores each reported nonce and fences stale submissions', async () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'restore-key-nonces-'));
  const source = join(dir, 'coordinator.sqlite');
  const store = new Store(':memory:');
  const keys = [{ key: 4, latest: 41 }, { key: 5, latest: 83 }];
  const markets = { BTC: { market_id: 4096, size_decimals: 5, price_decimals: 1 } };
  const limits = { maxNotional: 1000, maxTotalNotional: 2000, maxPendingOrders: 3, snapshotMaxAgeMs: 1000, leaseTtlMs: 100 };
  function open(file: string, key: number) {
    const h = harness();
    const account = { ...binding, apiKeyId: String(key) };
    const bridge = createLighterTestnetBridge(account, { ...h.options, keyIndex: key }, markets);
    const coordinator = new ExecutionCoordinator(file, account, limits, bridge, () => 10000);
    const report = (nextNonce: number) => coordinator.reconcileAccount({ ...account, verified: true, sequence: 1,
      observedAt: 10000, nextNonce, equity: 1000, available: 800, grossNotional: 0, positions: {},
      dailyLoss: { day: '1970-01-01', startEquity: 1000, netCashFlow: 0 } });
    return { coordinator, account, report, calls: h.calls, requests: h.requests };
  }

  try {
    for (const { key, latest } of keys) {
      const writer = open(source, key);
      try {
        writer.report(latest - 1);
        writer.report(latest);
      } finally { writer.coordinator.close(); }
    }
    const backup = new DbBackup(store, new DecisionJournal(store), { dbPath: source, localDir: join(dir, 'backups') });
    const result = await backup.run();
    if (!result.ok || !result.file) throw new Error(result.error ?? 'Missing coordinator backup');
    const manifest = verifyBackup(result.file);

    // Each key gets an independent restore of the same snapshot. An acknowledged
    // control order for one key must not block the other key's control order.
    for (const { key, latest } of keys) {
      const copy = restoreCheck(result.file, join(dir, 'restored-' + key));
      expect(verifyBackup(copy.restored)).toEqual(manifest);
      const audit = new Database(copy.restored, { readonly: true });
      try {
        expect(audit.query('SELECT key_id,next_nonce FROM oms_observed_nonces ORDER BY key_id').all()).toEqual(
          keys.map(k => ({ key_id: JSON.stringify(['testnet', '300', '7', String(k.key)]), next_nonce: k.latest })));
        expect(audit.query('SELECT nonce FROM oms_nonces').all()).toEqual([]);
      } finally { audit.close(); }

      const sender = open(copy.restored, key);
      const peer = open(copy.restored, key);
      try {
        expect(() => sender.report(latest - 1)).toThrow('Testnet reported nonce rollback');
        expect(sender.calls).toHaveLength(0);
        expect(sender.requests).toHaveLength(0);
        sender.report(latest);
        sender.coordinator.authorizeSession(sender.account);
        sender.coordinator.prepare({ clientId: 'restore-control', symbol: 'BTC', side: 'buy',
          quantity: 5, worstPrice: 10, margin: 20, reduceOnly: false });
        peer.report(latest + 1);
        await expect(sender.coordinator.submit('restore-control')).rejects.toThrow('Stale testnet nonce');
        expect(sender.coordinator.get('restore-control')).toMatchObject({ state: 'prepared', nonce: null });
        expect(sender.calls).toHaveLength(0);
        expect(sender.requests).toHaveLength(0);

        sender.report(latest + 1);
        expect(await sender.coordinator.submit('restore-control')).toMatchObject({ state: 'acknowledged', nonce: latest + 1 });
        expect(sender.calls.map(args => args[16])).toEqual([latest + 1]);
        expect(sender.requests.map(req => req.init.method)).toEqual(['POST']);
      } finally {
        peer.coordinator.close();
        sender.coordinator.close();
      }
    }
    expect(verifyBackup(result.file)).toEqual(manifest);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function restoreFromCli(file: string, target: string, pin: IntegrityManifest) {
  const cli = Bun.spawnSync([process.execPath, join(import.meta.dir, '../scripts/verify-backup.ts'),
    file, '--restore-pinned-to', target, pin.sha256]);
  if (cli.exitCode !== 0) throw new Error(cli.stderr.toString().trim());
  return JSON.parse(cli.stdout.toString()).restored as string;
}

function restoreFromRemoteFixture(file: string, target: string, pin: IntegrityManifest) {
  const remote = 'fixture:coordinator';
  const objectId = remote + '/' + pin.sha256;
  const calls: string[] = [];
  let staged = '';
  const command: RcloneCommand = (_exe, args) => {
    calls.push(args[0]);
    if (args[0] === 'listremotes') return JSON.stringify([{ name: 'fixture', type: 's3' }]);
    expect(args[1]).toBe(objectId);
    if (args[0] === 'lsjson') return JSON.stringify({ IsDir: false, Size: pin.bytes });
    expect(args[0]).toBe('copyto');
    expect(args.slice(3, 7)).toEqual(['--max-transfer', pin.bytes + 'B', '--cutoff-mode', 'hard']);
    staged = args[2];
    copyFileSync(file, staged);
    return '';
  };
  try {
    return withRcloneBackupReadback({ remote }, pin, (downloaded, receipt) => {
      expect(receipt).toMatchObject({ objectId, sha256: pin.sha256, bytes: pin.bytes, readbackVerified: true });
      writeManifest(downloaded, createManifest(downloaded, 'sqlite'));
      return restoreCheck(downloaded, target, pin.sha256).restored;
    }, command);
  } finally {
    expect(calls).toEqual(['listremotes', 'lsjson', 'copyto']);
    expect(existsSync(staged)).toBe(false);
  }
}

async function runCoordinatorRestoreDrill(restore: typeof restoreFromCli, refusal: string) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'older-coordinator-backup-'));
  const source = join(dir, 'coordinator.sqlite');
  const store = new Store(':memory:');
  const backup = new DbBackup(store, new DecisionJournal(store), { dbPath: source, localDir: join(dir, 'backups') });
  const h = harness();
  const bridge = createLighterTestnetBridge(binding, h.options, { BTC: { market_id: 4096, size_decimals: 5, price_decimals: 1 } });
  const limits = { maxNotional: 1000, maxTotalNotional: 2000, maxPendingOrders: 3, snapshotMaxAgeMs: 1000, leaseTtlMs: 100 };
  const account = { ...binding, verified: true as const, sequence: 1, observedAt: 10000, equity: 1000,
    available: 800, grossNotional: 0, positions: {}, dailyLoss: { day: '1970-01-01', startEquity: 1000, netCashFlow: 0 } };
  const open = (file: string) => new ExecutionCoordinator(file, binding, limits, bridge, () => 10000);
  const writer = open(source);
  async function capture(nextNonce: number) {
    writer.reconcileAccount({ ...account, nextNonce });
    const result = await backup.run();
    if (!result.ok || !result.file) throw new Error(result.error ?? 'Missing coordinator snapshot');
    // Retain the receipt at backup time, before selecting either candidate for restore.
    return { file: result.file, receipt: verifyBackup(result.file) };
  }
  let authorizations = 0;
  async function recoverAndSubmit(file: string, target: string, pin: IntegrityManifest, nextNonce: number) {
    const restored = restore(file, target, pin);
    expect(verifyBackup(restored).sha256).toBe(pin.sha256);
    const readback = new Database(restored, { readonly: true });
    try {
      expect(readback.query('SELECT next_nonce FROM oms_observed_nonces').all()).toEqual([{ next_nonce: nextNonce }]);
    } finally { readback.close(); }
    const coordinator = open(restored);
    try {
      coordinator.reconcileAccount({ ...account, nextNonce });
      authorizations++;
      coordinator.authorizeSession(binding);
      coordinator.prepare({ clientId: 'restored', symbol: 'BTC', side: 'buy', quantity: 5, worstPrice: 10, margin: 20, reduceOnly: false });
      return await coordinator.submit('restored');
    } finally { coordinator.close(); }
  }

  try {
    const older = await capture(40);
    const latest = await capture(41);
    expect(older.receipt.sha256).not.toBe(latest.receipt.sha256);
    expect(older.receipt.bytes).toBe(latest.receipt.bytes);
    // An intact historical backup passes the unpinned integrity-only restore.
    const control = restoreCheck(older.file, join(dir, 'integrity-only'));
    expect(verifyBackup(control.restored)).toEqual(older.receipt);
    const audit = new Database(control.restored, { readonly: true });
    try {
      expect(audit.query('SELECT next_nonce FROM oms_observed_nonces').all()).toEqual([{ next_nonce: 40 }]);
    } finally { audit.close(); }

    const target = join(dir, 'pinned-recovery');
    await expect(recoverAndSubmit(older.file, target, latest.receipt, 40)).rejects.toThrow(refusal);
    expect(existsSync(target)).toBe(false);
    expect(authorizations).toBe(0);
    expect(h.calls).toHaveLength(0);
    expect(h.requests).toHaveLength(0);

    expect(await recoverAndSubmit(latest.file, target, latest.receipt, 41)).toMatchObject({ state: 'acknowledged', nonce: 41 });
    expect(authorizations).toBe(1);
    expect(h.calls.map(args => args[16])).toEqual([41]);
    expect(h.requests.map(req => req.init.method)).toEqual(['POST']);
    expect(verifyBackup(older.file)).toEqual(older.receipt);
    expect(verifyBackup(latest.file)).toEqual(latest.receipt);
    console.info('Coordinator restore drill: ' + JSON.stringify({ refusal, bytes: latest.receipt.bytes, olderSnapshotSha256: older.receipt.sha256,
      latestReceiptSnapshotSha256: latest.receipt.sha256, signedNonces: h.calls.map(args => args[16]), mockRequests: h.requests.length }));
  } finally {
    writer.close();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test.each([
  { name: 'latest backup receipt rejects a valid older coordinator snapshot before authorization',
    restore: restoreFromCli, refusal: 'differs from the retained backup receipt' },
  { name: 'remote backup readback refuses older coordinator bytes before authorization',
    restore: restoreFromRemoteFixture, refusal: 'Remote readback checksum mismatch' },
])('$name', ({ restore, refusal }) => runCoordinatorRestoreDrill(restore, refusal));

const rcloneExecutable = process.env.ALGORY_TEST_RCLONE;
test.skipIf(!rcloneExecutable)('real rclone loopback S3 rejects stale coordinator bytes before authorization', async () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'coordinator-loopback-s3-'));
  try {
    await withLoopbackS3(dir, rcloneExecutable!, async env => {
      await runCoordinatorRestoreDrill((file, target, pin) => {
        // Deliberately replace the same fixture object, even for equal sizes and modification times.
        const remote = 's3fixture:fixture-bucket/coordinator';
        const put = Bun.spawnSync([rcloneExecutable!, 'copyto', file, remote + '/' + pin.sha256, '--ignore-times'], { env, timeout: 15000 });
        if (!put.success) throw new Error(put.stderr.toString());
        const cli = Bun.spawnSync([process.execPath, join(import.meta.dir, 'fixtures/coordinator-s3-readback.ts'),
          remote, target, pin.sha256, String(pin.bytes)], { env, timeout: 15000 });
        if (!cli.success) throw new Error(cli.stderr.toString().trim());
        return JSON.parse(cli.stdout.toString()).restored as string;
      }, 'Remote readback checksum mismatch');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 45000);
