// Isolation: fake window and storage objects only; tokens are generated at runtime and never written to disk.
import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureOperatorToken, operatorHeaders } from '../src/web/operator-session';

const STORAGE_KEY = 'algory.operator';

function fakeStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.has(key) ? values.get(key)! : null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

function fakeWindow(hash: string, pathname = '/', search = '') {
  const storage = fakeStorage();
  const replaced: { data: unknown; unused: string; url: string | URL | null | undefined }[] = [];
  const win = {
    location: { hash, pathname, search },
    history: { replaceState: (data: unknown, unused: string, url?: string | URL | null) => { replaced.push({ data, unused, url }); } },
    sessionStorage: storage,
  };
  return { win: win as unknown as Pick<Window, 'location' | 'history' | 'sessionStorage'>, storage, replaced };
}

const token = () => randomBytes(32).toString('base64url');

describe('captureOperatorToken', () => {
  test('stores the fragment token in sessionStorage and strips the fragment', () => {
    const value = token();
    const { win, storage, replaced } = fakeWindow(`#operator=${value}`, '/desk', '?view=fleet');
    expect(captureOperatorToken(win)).toBe(true);
    expect(storage.values.get(STORAGE_KEY)).toBe(value);
    expect(replaced).toEqual([{ data: null, unused: '', url: '/desk?view=fleet' }]);
  });

  test('leaves storage and history alone without an operator fragment', () => {
    for (const hash of ['', '#', '#research', '#other=1']) {
      const { win, storage, replaced } = fakeWindow(hash);
      storage.values.set(STORAGE_KEY, 'existing');
      expect(captureOperatorToken(win)).toBe(false);
      expect(storage.values.get(STORAGE_KEY)).toBe('existing');
      expect(replaced).toEqual([]);
    }
  });

  test('strips but does not store a malformed operator fragment', () => {
    for (const bad of ['', 'short', `${token()}\r\nX-Injected: 1`, `${token()}%20`]) {
      const { win, storage, replaced } = fakeWindow(`#operator=${bad}`);
      expect(captureOperatorToken(win)).toBe(false);
      expect(storage.values.has(STORAGE_KEY)).toBe(false);
      expect(replaced).toHaveLength(1);
    }
  });
});

/** Index of the innermost `(` that encloses `index` and is still open there, or -1. */
function enclosingOpenParen(source: string, index: number) {
  let depth = 0;
  for (let i = index - 1; i >= 0; i--) {
    const ch = source[i];
    if (ch === ')') depth++;
    else if (ch === '(') { if (depth === 0) return i; depth--; }
  }
  return -1;
}

function matchingCloseParen(source: string, open: number) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(') depth++;
    else if (source[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Every `method: 'POST'` in src/web with the call expression that carries it. */
function webPostCalls() {
  const webDirectory = join(import.meta.dir, '..', 'src', 'web');
  const files = readdirSync(webDirectory, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.tsx?$/.test(file) && !file.split(/[\\/]/).includes('vendor') && lstatSync(join(webDirectory, file)).isFile());
  const calls: { site: string; callee: string; call: string }[] = [];
  for (const file of files) {
    const source = readFileSync(join(webDirectory, file), 'utf8');
    for (const match of source.matchAll(/method\s*:\s*(['"`])post\1/gi)) {
      const line = source.slice(0, match.index).split('\n').length;
      const open = enclosingOpenParen(source, match.index!);
      const close = open < 0 ? -1 : matchingCloseParen(source, open);
      const callee = open < 0 ? '' : (/([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\s*$/.exec(source.slice(Math.max(0, open - 80), open))?.[1] ?? '');
      calls.push({ site: `src/web/${file.replace(/\\/g, '/')}:${line}`, callee, call: close < 0 ? '' : source.slice(open, close + 1) });
    }
  }
  return calls;
}

describe('src/web POST call sites', () => {
  test('every POST, through fetch( or the api<...>( wrapper, sends operatorHeaders()', () => {
    const calls = webPostCalls();
    // Sanity: the scanner must see the known call sites, including ResearchLab's api<Job>( wrapper calls.
    expect(calls.length).toBeGreaterThanOrEqual(13);
    expect(calls.filter(c => c.site.startsWith('src/web/ResearchLab.tsx') && c.callee === 'api').length).toBeGreaterThanOrEqual(3);
    expect(calls.filter(c => c.callee !== 'fetch' && c.callee !== 'api').map(c => `${c.site} posts through '${c.callee}'`)).toEqual([]);
    expect(calls.filter(c => !c.call.includes('operatorHeaders()')).map(c => `${c.site} is missing ...operatorHeaders()`)).toEqual([]);
  });
});

describe('operatorHeaders', () => {
  test('returns the operator header when a token is stored', () => {
    const value = token();
    expect(operatorHeaders(fakeStorage({ [STORAGE_KEY]: value }))).toEqual({ 'X-Algory-Operator': value });
  });

  test('returns no header without a stored token', () => {
    expect(operatorHeaders(fakeStorage())).toEqual({});
    expect(operatorHeaders(fakeStorage({ [STORAGE_KEY]: '' }))).toEqual({});
  });
});
