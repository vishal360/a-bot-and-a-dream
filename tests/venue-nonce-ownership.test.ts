// Isolation: reads repository sources only; self-tests scan synthetic in-memory sources with fake file names.
// VENUE-04: only ExecutionCoordinator allocates, increments or invents nonces.
import { describe, test, expect } from 'bun:test';
import ts from 'typescript';

type Rule = 'a' | 'b' | 'c' | 'd';
type Finding = { file: string; line: number; rule: Rule; text: string };

/** Placeholder until the scanner exists (TDD RED). */
function scanSource(file: string, text: string, options: { ignoreCoordinatorExemption?: boolean } = {}): Finding[] {
  void ts; void file; void text; void options;
  return [];
}

const rules = (file: string, text: string) => scanSource(file, text).map(finding => finding.rule);

describe('nonce scanner self-tests', () => {
  test('A: increment of a nonce variable outside the coordinator is rule (b)', () => {
    expect(rules('src/venue-fake.ts', 'let nonce = 1; nonce++;')).toEqual(['b']);
    expect(rules('src/fake.ts', 'let nonce = 1; --nonce;')).toEqual(['b']);
    expect(rules('scripts/fake.tsx', 'let nextNonceValue = 1; nextNonceValue--; const el = <div/>;')).toEqual(['b']);
  });
  test('B: compound and binary arithmetic on a /nonce/i operand is rule (b)', () => {
    expect(rules('src/fake.ts', 'let nonce = 1; nonce += 1;')).toEqual(['b']);
    expect(rules('src/fake.ts', 'let nonce = 1; nonce -= 1;')).toEqual(['b']);
    expect(rules('src/fake.ts', 'let nonce = 1; const n = (nonce) + 1;')).toEqual(['b']);
    expect(rules('src/fake.ts', 'declare const x: { nonce?: number }; const n = (x.nonce ?? 0) - 1;')).toEqual(['b']);
    expect(rules('src/fake.ts', 'declare const x: { apiNonce?: number }; const n = 1 + (x.apiNonce! as number);')).toEqual(['b']);
    expect(rules('src/fake.ts', 'declare const state: { Nonce: number }; state.Nonce = state.Nonce + 1;')).toEqual(['b']);
    expect(rules('src/fake.ts', 'let nonce = 1; const ok = nonce > 2 ** 48 - 1; const m = nonce * 2;')).toEqual([]);
  });
  test('C: nonce table names and nextNonce literals outside the coordinator are rules (a) and (c)', () => {
    expect(rules('src/fake.ts', `const q = 'INSERT INTO oms_nonces VALUES (?)';`)).toEqual(['a']);
    expect(rules('src/fake.ts', 'const q = `SELECT * FROM oms_highwater`;')).toEqual(['a']);
    expect(rules('src/fake.ts', 'declare const t: string; const q = `SELECT ${t} FROM oms_observed_nonces`;')).toEqual(['a']);
    expect(rules('src/fake.ts', `const path = '/api/v1/nextNonce';`)).toEqual(['c']);
    expect(rules('src/fake.ts', 'declare const a: number; const path = `/api/v1/nextNonce?account_index=${a}`;')).toEqual(['c']);
    expect(rules('src/lighter-testnet-adapter.ts', `const path = '/api/v1/nextNonce';`)).toEqual([]);
    expect(rules('src/lighter-testnet-adapter.ts', `const q = 'oms_nonces';`)).toEqual(['a']);
  });
  test('D: calling nextNonce() outside the allowed reader is rule (c)', () => {
    expect(rules('src/venue-fake.ts', 'declare const adapter: { nextNonce(): Promise<number> }; adapter.nextNonce();')).toEqual(['c']);
    expect(rules('scripts/fake.ts', 'declare const a: { b: { nextNonce(): number } }; const n = a.b.nextNonce();')).toEqual(['c']);
    expect(rules('src/lighter-testnet-adapter.ts', 'declare const adapter: { nextNonce(): Promise<number> }; adapter.nextNonce();')).toEqual([]);
  });
  test('E: invented nonce values in execution-set object literals are rule (d)', () => {
    for (const file of ['src/lighter-testnet-adapter.ts', 'src/testnet-execution-bridge.ts', 'src/venue-lighter-execution.ts']) {
      expect(rules(file, 'const o = { nonce: Date.now() };')).toEqual(['d']);
      expect(rules(file, 'const o = { nonce: 5 };')).toEqual(['d']);
      expect(rules(file, `const o = { 'nonce': Math.random() };`)).toEqual(['d']);
      expect(rules(file, 'declare const nonce: number; const o = { nonce };')).toEqual([]);
      expect(rules(file, 'declare const request: { nonce: number }; const o = { nonce: request.nonce };')).toEqual([]);
      expect(rules(file, 'declare const nonce: number; const o = { clientOrderIndex: nonce, nonce: nonce };')).toEqual([]);
    }
    expect(rules('src/fake.ts', 'const o = { nonce: 5 };')).toEqual([]);
    expect(rules('src/venue/nested.ts', 'const o = { nonce: 5 };')).toEqual([]);
  });
  test('F: the same violations inside the coordinator produce no findings', () => {
    const planted = [
      'let nonce = 1; nonce++; nonce += 1; const n = (nonce) + 1;',
      `const q = 'INSERT INTO oms_nonces'; const h = 'oms_highwater'; const o = 'oms_observed_nonces'; const p = '/api/v1/nextNonce';`,
      'declare const adapter: { nextNonce(): number }; adapter.nextNonce(); const x = { nonce: Date.now() };',
    ].join('\n');
    expect(scanSource('src/execution-coordinator.ts', planted)).toEqual([]);
    expect(rules('src/execution-coordinator-copy.ts', planted).sort()).toEqual(['a', 'a', 'a', 'b', 'b', 'b', 'c', 'c']);
    const exempted = scanSource('src/execution-coordinator.ts', planted, { ignoreCoordinatorExemption: true });
    expect(exempted.map(finding => finding.rule).sort()).toEqual(['a', 'a', 'a', 'b', 'b', 'b', 'c', 'c']);
  });
  test('findings carry the file, a 1-based line and the offending text', () => {
    expect(scanSource('src/fake.ts', 'const a = 1;\nlet nonce = 0;\nnonce++;')).toEqual([{ file: 'src/fake.ts', line: 3, rule: 'b', text: 'nonce++' }]);
  });
});
