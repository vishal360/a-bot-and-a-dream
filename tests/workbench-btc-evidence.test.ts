import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ResearchTrials } from '../src/research-trials';
import { buildWorkbenchBtcBrief, verifyWorkbenchBtcClaims } from '../src/workbench-btc-brief';
import { publishWorkbenchBtcDevelopment, readWorkbenchBtcDevelopment } from '../src/workbench-btc-evidence';
import { seedWorkbenchBtcEvidence } from './fixtures/workbench-btc-evidence';

test('Workbench shows exact sealed outcomes, imports once, and hides data after tampering', () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-workbench-'));
  try {
    const fixture = seedWorkbenchBtcEvidence(dir), { registryPath, catalog, directory, trialId, reportSha256 } = fixture;
    const db = new ResearchTrials(registryPath, { readonly: true });
    try {
      expect(readWorkbenchBtcDevelopment(catalog, db).entries).toMatchObject([{ trialId, status: 'unpublished', outcome: 'parked', facts: null }]);
      expect(existsSync(catalog)).toBe(false);
      expect(publishWorkbenchBtcDevelopment(registryPath, catalog, directory, trialId)).toEqual({ state: 'published', trialId, reportSha256, candidates: 2 });
      expect(publishWorkbenchBtcDevelopment(registryPath, catalog, directory, trialId).state).toBe('already-published');
      expect(readdirSync(join(catalog, trialId)).sort()).toEqual(['development-report.json', 'plan.json']);
      const view = readWorkbenchBtcDevelopment(catalog, db);
      expect(view.entries[0]).toMatchObject({ status: 'verified', reportSha256, facts: { capitalMicros: 10_000_000_000, candidates: [
        { rule: 'btc-hourly-trend-breadth-v1', scenarios: [expect.any(Object), { cost: 5, closedCycles: 61,
          excessCashMicros: '-69976030', excessMatchedMicros: '149911117', checks: ['cash-floor', 'interval-overlaps-floor'] }, expect.any(Object)] },
        { rule: 'btc-hourly-failed-auction-v1' },
      ] } });
      expect(JSON.stringify(view)).not.toContain(directory);
      expect(JSON.stringify(view)).not.toContain('confirmation');
      expect(db.list()).toHaveLength(1);
      appendFileSync(join(catalog, trialId, 'development-report.json'), '\n');
      expect(readWorkbenchBtcDevelopment(catalog, db).entries).toEqual([{ trialId, status: 'invalid', facts: null }]);
      expect(() => publishWorkbenchBtcDevelopment(registryPath, catalog, directory, trialId)).toThrow('differs from the registry seal');
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Workbench refuses confirmation material and an unsealed replacement before making a catalog', () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-workbench-scope-'));
  try {
    const confirmation = seedWorkbenchBtcEvidence(join(dir, 'protected'), 'confirmation');
    expect(() => publishWorkbenchBtcDevelopment(confirmation.registryPath, confirmation.catalog, confirmation.directory, confirmation.trialId))
      .toThrow('registry-sealed Stage A development');
    const protectedLedger = new ResearchTrials(confirmation.registryPath, { readonly: true });
    try { expect(readWorkbenchBtcDevelopment(confirmation.catalog, protectedLedger).entries).toEqual([]); }
    finally { protectedLedger.close(); }
    const development = seedWorkbenchBtcEvidence(join(dir, 'development'));
    appendFileSync(join(development.directory, 'plan.json'), '\n');
    expect(() => publishWorkbenchBtcDevelopment(development.registryPath, development.catalog, development.directory, development.trialId))
      .toThrow('differs from the registry seal');
    expect(existsSync(development.catalog)).toBe(false);
    expect(readWorkbenchBtcDevelopment(development.catalog, null)).toMatchObject({ registryAvailable: false, entries: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a BTC research brief verifies exact citations and distinguishes unknowns', () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-workbench-brief-'));
  try {
    const fixture = seedWorkbenchBtcEvidence(dir);
    const { registryPath, catalog, directory, trialId, reportSha256 } = fixture;
    publishWorkbenchBtcDevelopment(registryPath, catalog, directory, trialId);
    const db = new ResearchTrials(registryPath, { readonly: true });
    try {
      const request = { trialId, reportSha256, asOf: new Date().toISOString() };
      const brief = buildWorkbenchBtcBrief(catalog, db, request);
      const fact = brief.facts.find(row => row.field === 'candidate.btc-hourly-trend-breadth-v1.cost.5.excessCashMicros')!;
      const claim = { claim: 'value', evidenceId: fact.evidenceId, value: '-69976030', unit: 'quote-micros' };
      const unknown = { claim: 'unknown', field: 'actualFills', reason: 'outside-historical-simulation' };
      expect(verifyWorkbenchBtcClaims(brief, [claim, unknown])).toMatchObject({ valid: true, results: [
        { status: 'supported' }, { status: 'supported-unknown', field: 'actualFills' },
      ] });
      expect(verifyWorkbenchBtcClaims(brief, [claim, claim, { ...claim, unit: 'basis-points' }]).results[1].status).toBe('duplicate-field');
      expect(verifyWorkbenchBtcClaims(brief, [{ ...claim, value: -69976030 }]).results[0].status).toBe('wrong-value-or-unit');
      expect(verifyWorkbenchBtcClaims(brief, [{ ...claim, evidenceId: fact.evidenceId.replace(reportSha256, 'a'.repeat(64)) }]).results[0].status).toBe('unbound-citation');
      expect(verifyWorkbenchBtcClaims(brief, [{ ...unknown, reason: 'simulation-result-unavailable' }]).results[0].status).toBe('unknown-not-supported');
      expect(verifyWorkbenchBtcClaims(brief, Array(1)).valid).toBe(false);
      expect(() => buildWorkbenchBtcBrief(catalog, db, { ...request, asOf: '2000-01-01T00:00:00.000Z' })).toThrow('after the evidence cutoff');
      expect(() => buildWorkbenchBtcBrief(catalog, db, { ...request, reportSha256: 'f'.repeat(64) })).toThrow('differs from the caller');
      expect(JSON.stringify(brief)).not.toContain(directory);
      expect(brief.authority).toEqual({ researchOnly: true, approval: false, paperAuthorized: false, ordersAuthorized: false });
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Workbench refuses a sealed report whose plan adds an exposure-drift gate', () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-workbench-drift-'));
  try {
    const f = seedWorkbenchBtcEvidence(dir, 'development', 'parked', { maximumBlockExposureDriftBps: 250 });
    expect(() => publishWorkbenchBtcDevelopment(f.registryPath, f.catalog, f.directory, f.trialId)).toThrow('exposure-drift');
    expect(existsSync(f.catalog)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
