import { describe, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../scripts/paper-release-manifest';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';
import { syntheticReleaseChain } from '../src/paper-release-manifest-fixture';
import { assessPaperReleaseRollback } from '../src/paper-release-rollback';

const pin = (release: ReturnType<typeof syntheticReleaseChain>['genesis']) => ({ bytes: release.manifestBytes, sha256: release.manifestSha256 });
const authority = { paperActivation: false, liveExecution: false, approvalGranted: false } as const;

describe('BTC paper rollback', () => {
  test('parks an expired predecessor and pins the decision', () => {
    const chain = syntheticReleaseChain();
    const { sha256, ...plan } = assessPaperReleaseRollback(pin(chain.next), pin(chain.genesis), chain.now.next);
    expect(plan.disposition).toBe('park');
    expect(plan.reasons).toEqual(['predecessor-expired', 'predecessor-forward-evidence-stale']);
    expect(plan.authority).toEqual(authority);
    expect(sha256).toBe(sha256Hex(canonicalBytes(plan)));
    const boundary = assessPaperReleaseRollback(pin(chain.next), pin(chain.genesis), plan.predecessorExpiresAt);
    expect(boundary.reasons).toContain('predecessor-expired');
  });

  test('detects restoring any looser caps even if the predecessor is independently pinned', () => {
    const chain = syntheticReleaseChain(undefined, ({ header }) => {
      if (header.sequence === 1) return;
      header.limits = { ...header.limits, maxLeverage: 2, maxDailyLossMicros: '50000000', maxOrdersPerHour: 2 };
    });
    const plan = assessPaperReleaseRollback(pin(chain.next), pin(chain.genesis), chain.now.next);
    expect(plan.disposition).toBe('park');
    expect(plan.higherLimits).toEqual(['maxDailyLossMicros', 'maxLeverage', 'maxOrdersPerHour']);
  });

  test('rejects mismatched bytes, a pinned alternative predecessor, and invalid decision times', () => {
    const chain = syntheticReleaseChain();
    const other = syntheticReleaseChain(undefined, ({ header }) => {
      header.limits = { ...header.limits, maxLeverage: 1 };
    });
    expect(() => assessPaperReleaseRollback(pin(chain.next), { ...pin(chain.genesis), sha256: other.genesis.manifestSha256 }, chain.now.next)).toThrow('does not match');
    expect(() => assessPaperReleaseRollback(pin(chain.next), pin(other.genesis), chain.now.next)).toThrow('outside the pinned predecessor chain');
    expect(() => assessPaperReleaseRollback(pin(chain.next), pin(chain.genesis), '2026-03-25')).toThrow('canonical UTC');
  });

  test('never grants activation on the review-only path', () => {
    const chain = syntheticReleaseChain(undefined, ({ header }) => {
      if (header.sequence === 2) header.validity = { issuedAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-10T00:00:00.000Z' };
    });
    const plan = assessPaperReleaseRollback(pin(chain.next), pin(chain.genesis), '2026-02-26T00:00:00.000Z');
    expect(plan.disposition).toBe('review-required');
    expect(plan.authority).toEqual(authority);
  });

  test('CLI rehearsal recovers an interrupted transaction and parks once on retry', () => {
    const result = main(['rehearse-rollback']);
    expect(result.code).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.fixtureOnly).toBe(true);
    expect(report.recoveredActiveSha256).toBe(report.receipt.plan.currentManifestSha256);
    expect(report.activeSha256).toBeNull();
    expect(report.auditRows).toBe(1);
    expect(report.retryIdempotent).toBe(true);
    expect(report.receipt.outcome).toBe('parked');
    expect(report.receipt.plan.reasons).toEqual(['predecessor-expired', 'predecessor-forward-evidence-stale']);
    expect(report.receipt.predecessorReviewSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(report.receipt.currentReviewSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(report.authority).toEqual(authority);
  });

  test('CLI plans against the age of the pinned forward window even before predecessor expiry', () => {
    const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-rollback-age-'));
    try {
      // Overlap the declared validity windows to isolate the decision-time age check.
      const planAt = (now: string, inconsistentEnd = false) => {
        const chain = syntheticReleaseChain(undefined, ({ header }) => {
          if (header.sequence === 1) {
            header.validity = { issuedAt: '2026-02-23T00:00:00.000Z', expiresAt: '2026-03-09T00:00:00.000Z' };
            if (inconsistentEnd) header.measured.to = '2026-02-20T00:00:00.000Z';
          } else {
            header.validity = { issuedAt: '2026-03-06T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z' };
          }
        });
        const current = join(root, 'current.json'), previous = join(root, 'previous.json');
        writeFileSync(current, chain.next.manifestBytes);
        writeFileSync(previous, chain.genesis.manifestBytes);
        const result = main(['rollback-plan', current, chain.next.manifestSha256, previous, chain.genesis.manifestSha256, now]);
        return { code: result.code, plan: JSON.parse(result.stdout) };
      };
      expect(planAt('2026-03-07T00:00:00.000Z')).toMatchObject({ code: 3, plan: { disposition: 'review-required', reasons: [], authority } });
      expect(planAt('2026-03-07T00:00:00.001Z')).toMatchObject({ code: 1, plan: { disposition: 'park', reasons: ['predecessor-forward-evidence-stale'], authority } });
      expect(planAt('2026-03-07T00:00:00.001Z', true)).toMatchObject({ code: 1, plan: { disposition: 'park', reasons: ['predecessor-forward-window-unbound'], authority } });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('CLI planning reads pinned files and returns the park exit code', () => {
    const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-rollback-test-'));
    try {
      const dir = join(root, 'fixture');
      const chain = syntheticReleaseChain();
      expect(main(['emit-fixture', dir]).code).toBe(0);
      const args = ['rollback-plan', join(dir, 'next.manifest.json'), chain.next.manifestSha256, join(dir, 'genesis.manifest.json')];
      const plan = main([...args, chain.genesis.manifestSha256, chain.now.next]);
      expect(plan.code).toBe(1);
      expect(JSON.parse(plan.stdout).disposition).toBe('park');
      expect(main([...args, '0'.repeat(64), chain.now.next]).code).toBe(64);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
