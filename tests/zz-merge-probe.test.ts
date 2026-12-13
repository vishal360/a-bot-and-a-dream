// Deliberate merge-blocking probe for plan 01-13. This test must fail so the PR is BLOCKED.
// The PR that carries it is closed unmerged; this file must never reach main.
import { expect, test } from 'bun:test';

test('deliberate merge-blocking probe', () => {
  expect(1).toBe(2);
});
