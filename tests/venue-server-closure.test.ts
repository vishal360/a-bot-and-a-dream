// Isolation: reads repository sources only; the negative control writes to a temporary directory it removes.
// Two independent walkers prove src/server.ts never reaches execution code, directly or transitively.
import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { sourceClosure } from '../src/research-trials';

const root = fileURLToPath(new URL('../', import.meta.url));
const FORBIDDEN_FILES = ['src/execution-coordinator.ts', 'src/testnet-execution-bridge.ts', 'src/lighter-testnet-adapter.ts', 'src/venue-lighter-execution.ts', 'src/execution-account-halt.ts'];
const FORBIDDEN_PATTERN = /execution-(coordinator|bridge)|testnet-adapter|venue-.*execution/;
const TIMEOUT = 30_000;

const isFile = (path: string) => { try { return statSync(path).isFile(); } catch { return false; } };

/** Walker B: breadth-first over ts.preProcessFile import records (includes `import type` and `export ... from`). */
function preProcessClosure(base: string, entries: string[]): string[] {
  const top = resolve(base), seen = new Set<string>(), queue = entries.map(entry => resolve(top, entry));
  while (queue.length) {
    const abs = queue.shift()!;
    const rel = relative(top, abs).split(sep).join('/');
    if (seen.has(rel)) continue;
    if (rel.startsWith('..')) throw new Error(`Import outside project: ${rel}`);
    seen.add(rel);
    if (!/\.tsx?$/.test(rel)) continue;
    for (const { fileName: spec } of ts.preProcessFile(readFileSync(abs, 'utf8'), true, true).importedFiles) {
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
      const target = resolve(dirname(abs), spec);
      const found = [target, `${target}.ts`, `${target}.tsx`, join(target, 'index.ts')].find(isFile);
      if (!found) throw new Error(`Unresolved import ${spec} in ${rel}`);
      queue.push(found);
    }
  }
  return [...seen].sort();
}

const walkerA = () => sourceClosure(root, ['src/server.ts']).map(source => source.file);
const walkerB = () => preProcessClosure(root, ['src/server.ts']);

function expectNoExecutionCode(files: string[]) {
  for (const forbidden of FORBIDDEN_FILES) expect(files).not.toContain(forbidden);
  expect(files.filter(file => FORBIDDEN_PATTERN.test(file))).toEqual([]);
}

/** Exact non-literal loads that cannot reach repository modules. The archived auction fixture evaluates its
 *  sha256-pinned source snapshot as a data: URL module; a data: URL module cannot resolve relative specifiers. */
const ALLOWED_NON_LITERAL = new Set([
  "research/workbench/src/archived-auction-fixture.ts: import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))",
]);

/** Dynamic import( or require( calls whose first argument is not a string literal; these would hide edges from both walkers. */
function nonLiteralLoads(file: string): string[] {
  const text = readFileSync(resolve(root, file), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const loader = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');
      const first = node.arguments[0];
      if (loader && !(first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)))) found.push(`${file}: ${node.getText(source)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('both walkers reach Paper from the server and never reach execution code', () => {
  for (const files of [walkerA(), walkerB()]) {
    expect(files).toContain('src/server.ts');
    expect(files).toContain('src/paper.ts');
    expectNoExecutionCode(files);
  }
}, TIMEOUT);

test('the union of both closures holds no execution code', () => {
  // Walker A also follows new URL('./x.ts', import.meta.url) Worker entries, which preProcessFile does not.
  expectNoExecutionCode([...new Set([...walkerA(), ...walkerB()])]);
}, TIMEOUT);

test('no file in either closure loads a module through a non-literal specifier', () => {
  const files = [...new Set([...walkerA(), ...walkerB()])].filter(file => /\.tsx?$/.test(file));
  const loads = files.flatMap(nonLiteralLoads);
  expect(loads.filter(load => !ALLOWED_NON_LITERAL.has(load))).toEqual([]);
  // Every exemption must still match a live call, so a changed or removed site cannot leave a stale allowance.
  expect([...ALLOWED_NON_LITERAL].filter(allowed => !loads.includes(allowed))).toEqual([]);
}, TIMEOUT);

test('negative control: walker B detects a planted transitive import of the execution module', () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'algory-closure-'));
  try {
    writeFileSync(join(dir, 'entry.ts'), "import { x } from './dep';\n");
    writeFileSync(join(dir, 'dep.ts'), "export const x = 1; import './venue-lighter-execution';\n");
    writeFileSync(join(dir, 'venue-lighter-execution.ts'), '');
    const files = preProcessClosure(dir, ['entry.ts']);
    expect(files).toEqual(['dep.ts', 'entry.ts', 'venue-lighter-execution.ts']);
    expect(files.some(file => FORBIDDEN_PATTERN.test(file))).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, TIMEOUT);
