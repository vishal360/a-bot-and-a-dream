// Isolation: every run uses a fresh mkdtemp fixture database and an injected offline request; global fetch is refused and counted.
import { test, expect } from 'bun:test';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runPaperGolden, type GoldenArm, type GoldenRun } from './fixtures/paper-golden-driver';

const SLOW = 60_000;

async function offline(arm: GoldenArm): Promise<GoldenRun> {
  const original = globalThis.fetch;
  let outbound = 0;
  const refuse = () => { outbound++; throw new Error('Unexpected network request from Paper golden'); };
  const blocked = Object.assign(async () => refuse(), { preconnect: refuse });
  globalThis.fetch = blocked as unknown as typeof fetch;
  try {
    const run = runPaperGolden(arm);
    expect(globalThis.fetch).toBe(blocked as unknown as typeof fetch);
    const result = await run;
    expect(outbound).toBe(0);
    return result;
  } finally { globalThis.fetch = original; }
}

async function twice(arm: GoldenArm) {
  const first = await offline(arm), second = await offline(arm);
  expect(second.canonical).toBe(first.canonical);
  expect(second.sha256).toBe(first.sha256);
  expect(second.rowCounts).toEqual(first.rowCounts);
  expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);
  return first;
}

test('rest arm replays to identical canonical ledger bytes in fresh databases', async () => {
  const run = await twice('rest');
  expect(run.rowCounts.fills).toBeGreaterThan(0);
  expect(run.rowCounts.paper_funding).toBeGreaterThan(0);
}, SLOW);

test('restart arm is byte-identical and the funding retry after reopen adds no rows', async () => {
  const run = await twice('restart'), rest = await offline('rest');
  expect(run.fundingRetry).toEqual({ addedRows: 0, addedAuditRows: 0 });
  expect(run.rowCounts.paper_funding).toBe(rest.rowCounts.paper_funding);
  expect(run.rowCounts.fills).toBe(rest.rowCounts.fills);
}, SLOW);

test('stream arm is byte-identical with at least one paper-mainnet fill', async () => {
  const run = await twice('stream');
  expect(run.rowCounts.fills).toBeGreaterThanOrEqual(1);
}, SLOW);

test('canonical bytes carry no temp, drive-letter or backslash paths', async () => {
  const root = realpathSync(tmpdir());
  for (const arm of ['rest', 'restart', 'stream'] as const) {
    const { canonical } = await offline(arm);
    expect(canonical).not.toContain('algory-paper-parity-');
    expect(canonical).not.toContain(root);
    expect(canonical).not.toContain(root.replaceAll('\\', '/'));
    expect(canonical).not.toMatch(/[A-Za-z]:[\\/]/);
    expect(canonical).not.toMatch(/\\\\[A-Za-z0-9_.-]/);
  }
}, SLOW);

test('global fetch is never called by any arm', async () => {
  const original = globalThis.fetch;
  let outbound = 0;
  const refuse = () => { outbound++; throw new Error('Unexpected network request from Paper golden'); };
  globalThis.fetch = Object.assign(async () => refuse(), { preconnect: refuse }) as unknown as typeof fetch;
  try {
    for (const arm of ['rest', 'restart', 'stream'] as const) await runPaperGolden(arm);
  } finally { globalThis.fetch = original; }
  expect(outbound).toBe(0);
}, SLOW);
