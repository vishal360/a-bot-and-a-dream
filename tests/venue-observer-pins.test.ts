// Isolation: reads the 18 observer-pinned files and the committed manifest only; writes nothing.
// A deliberate feed release that changes a pinned file must regenerate this manifest with a fresh acceptance run.
import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { acceptanceSourceFiles, hashAcceptanceSources, type EvidenceHash } from '../scripts/lighter-acceptance-evidence';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('./fixtures/observer-pins.json', import.meta.url), 'utf8')) as EvidenceHash[];

test('the manifest lists exactly the 18 observer files in acceptance order', () => {
  expect(acceptanceSourceFiles).toHaveLength(18);
  expect(manifest.map(entry => entry.file)).toEqual([...acceptanceSourceFiles]);
});

test('every manifest entry carries a full sha256 and a positive byte size', () => {
  for (const entry of manifest) {
    expect(Object.keys(entry).sort()).toEqual(['bytes', 'file', 'sha256']);
    expect(Number.isSafeInteger(entry.bytes) && entry.bytes > 0).toBe(true);
    expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/);
  }
});

test('the working-tree observer files match the committed pins byte for byte', async () => {
  expect(await hashAcceptanceSources(root)).toEqual(manifest);
});
