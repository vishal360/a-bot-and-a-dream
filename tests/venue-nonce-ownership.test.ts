// Isolation: reads repository sources only; self-tests scan synthetic in-memory sources with fake file names.
// VENUE-04: only ExecutionCoordinator allocates, increments or invents nonces.
import { describe, test, expect } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));

type Rule = 'a' | 'b' | 'c' | 'd';
type Finding = { file: string; line: number; rule: Rule; text: string };

/** The only module allowed to allocate, persist or observe nonces. */
const COORDINATOR = 'src/execution-coordinator.ts';
/** Read-only nextNonce reader: it fetches the venue value but never chooses one. */
const NEXT_NONCE_READER = 'src/lighter-testnet-adapter.ts';
const NONCE_TABLES = ['oms_nonces', 'oms_highwater', 'oms_observed_nonces'];
const NONCE_NAME = /nonce/i;
/** Files that hand a nonce to the signer; a nonce there must be passed through, never invented. */
const isExecutionSet = (file: string) =>
  file === NEXT_NONCE_READER || file === 'src/testnet-execution-bridge.ts' || /^src\/venue-[^/]+\.ts$/.test(file);

/** Known non-OMS findings, keyed by file and rule. Every entry needs a reason and must match a finding. */
const ALLOWLIST: Readonly<Record<string, { rule: Rule; reason: string }>> = {
  'scripts/lighter-feed-drills.ts': { rule: 'b', reason: 'synthetic order_book begin_nonce in a feed drill' },
};
const allowed = (finding: Finding) => ALLOWLIST[finding.file]?.rule === finding.rule;

const ARITHMETIC = new Set([ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken, ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken]);
const STEP = new Set([ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken]);

/** Strips wrappers that do not change the value: parentheses, `!`, `as`, `satisfies` and the left side of `??`. */
function unwrap(node: ts.Expression): ts.Expression {
  for (;;) {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
      || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) node = node.left;
    else return node;
  }
}
const isNonceOperand = (node: ts.Expression) => {
  const inner = unwrap(node);
  return (ts.isIdentifier(inner) && NONCE_NAME.test(inner.text)) || (ts.isPropertyAccessExpression(inner) && NONCE_NAME.test(inner.name.text));
};
/** Identifier, or a property chain rooted at an identifier (`request.nonce`, `a.b.nonce`). */
const isPassThrough = (node: ts.Expression): boolean => {
  let inner = node;
  while (ts.isPropertyAccessExpression(inner)) inner = inner.expression;
  return ts.isIdentifier(inner);
};
const literalText = (node: ts.Node): string | undefined =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
    ? node.text : undefined;

/**
 * Rules (all skipped for the coordinator unless the exemption is removed):
 * (a) a literal naming an OMS nonce table; (b) ++/--/+=/-=/+/- on a /nonce/i operand;
 * (c) a nextNonce literal or `.nextNonce()` call outside the read-only reader;
 * (d) in the execution set, a `nonce:` property whose value is not passed through from an identifier.
 */
function scanSource(file: string, text: string, options: { ignoreCoordinatorExemption?: boolean } = {}): Finding[] {
  if (file === COORDINATOR && !options.ignoreCoordinatorExemption) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const findings: Finding[] = [];
  const report = (node: ts.Node, rule: Rule) => findings.push({
    file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, rule, text: node.getText(source).slice(0, 160),
  });
  const executionSet = isExecutionSet(file), reader = file === NEXT_NONCE_READER;
  const visit = (node: ts.Node) => {
    const literal = literalText(node);
    if (literal !== undefined) {
      if (NONCE_TABLES.some(table => literal.includes(table))) report(node, 'a');
      if (!reader && literal.includes('nextNonce')) report(node, 'c');
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && STEP.has(node.operator) && isNonceOperand(node.operand)) report(node, 'b');
    if (ts.isBinaryExpression(node) && ARITHMETIC.has(node.operatorToken.kind) && (isNonceOperand(node.left) || isNonceOperand(node.right))) report(node, 'b');
    if (!reader && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'nextNonce') report(node, 'c');
    if (executionSet && ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === 'nonce'
      && !isPassThrough(node.initializer)) report(node, 'd');
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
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

/** Repo-relative forward-slash paths of every .ts/.tsx file under `dir`, skipping excluded subtrees. */
function walk(dir: string, exclude: readonly string[] = []): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) { if (!exclude.includes(rel)) out.push(...walk(rel, exclude)); }
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) out.push(rel);
  }
  return out;
}

test('only ExecutionCoordinator allocates nonces', () => {
  const files = [...walk('src', ['src/web']), ...walk('scripts')].sort();
  for (const required of [COORDINATOR, NEXT_NONCE_READER, 'src/testnet-execution-bridge.ts']) expect(files).toContain(required);
  expect(files.some(file => file.startsWith('src/web/'))).toBe(false);
  expect(files.length).toBeGreaterThan(150);

  const findings = files.flatMap(file => scanSource(file, readFileSync(join(root, file), 'utf8')));
  const violations = findings.filter(finding => !allowed(finding));
  const format = (list: Finding[]) => list.map(f => `${f.file}:${f.line} (${f.rule}) ${f.text}`).join('\n');
  if (violations.length) throw new Error(`Nonce allocated or invented outside ${COORDINATOR}:\n${format(violations)}`);
  expect(violations).toEqual([]);

  for (const [file, entry] of Object.entries(ALLOWLIST)) {
    expect(entry.reason.trim().length).toBeGreaterThan(0);
    if (!findings.some(finding => finding.file === file && finding.rule === entry.rule)) throw new Error(`Stale allowlist entry: ${file} rule (${entry.rule})`);
  }

  const coordinator = scanSource(COORDINATOR, readFileSync(join(root, COORDINATOR), 'utf8'), { ignoreCoordinatorExemption: true });
  expect(coordinator.filter(finding => finding.rule === 'a').length).toBeGreaterThan(0);
  console.log(`nonce scan: ${files.length} files; allowlisted:\n${format(findings.filter(allowed))}`);
}, 30_000);
