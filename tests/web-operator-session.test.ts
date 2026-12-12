// Isolation: fake window and storage objects only; tokens are generated at runtime and never written to disk.
import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureOperatorToken, operatorHeaders, redeemBootstrapCode } from '../src/web/operator-session';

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
    // The one bounded exception: the bootstrap redemption runs before a token exists, so it cannot carry one.
    const all = webPostCalls();
    const redemption = all.filter(c => c.call.includes("'/api/operator/bootstrap'"));
    expect(redemption.map(c => c.site.replace(/:\d+$/, ''))).toEqual(['src/web/operator-session.ts']);
    const calls = all.filter(c => !redemption.includes(c));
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

describe('redeemBootstrapCode', () => {
  type Call = { input: string; init: RequestInit };
  const recorder = (response: () => Response) => {
    const log: string[] = [], calls: Call[] = [];
    const fetchFn = (async (input: string, init: RequestInit) => { log.push('fetch'); calls.push({ input, init }); return response(); }) as unknown as typeof fetch;
    return { log, calls, fetchFn };
  };
  const windowWith = (search: string, log: string[], pathname = '/', hash = '') => {
    const made = fakeWindow(hash, pathname, search);
    const replaceState = made.win.history.replaceState.bind(made.win.history);
    (made.win.history as { replaceState: History['replaceState'] }).replaceState = (data, unused, url) => { log.push('replaceState'); replaceState(data, unused, url); };
    return made;
  };

  test('strips ?bootstrap= before the exchange, posts the code as same-origin JSON and stores the returned token', async () => {
    const code = token(), browser = token();
    const { log, calls, fetchFn } = recorder(() => Response.json({ token: browser }));
    const { win, storage, replaced } = windowWith(`?view=fleet&bootstrap=${code}`, log, '/desk', '#research');
    expect(await redeemBootstrapCode(win, fetchFn)).toBe(true);
    expect(log).toEqual(['replaceState', 'fetch']);
    expect(replaced).toEqual([{ data: null, unused: '', url: '/desk?view=fleet#research' }]);
    expect(calls).toHaveLength(1);
    expect(calls[0].input).toBe('/api/operator/bootstrap');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(calls[0].init.credentials ?? 'same-origin').toBe('same-origin');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ code });
    expect(storage.values.get(STORAGE_KEY) === browser).toBe(true);
  });

  test('a bootstrap-only query leaves a clean path', async () => {
    const { log, fetchFn } = recorder(() => Response.json({ token: token() }));
    const { win, replaced } = windowWith(`?bootstrap=${token()}`, log);
    expect(await redeemBootstrapCode(win, fetchFn)).toBe(true);
    expect(replaced.map(r => r.url)).toEqual(['/']);
  });

  test('without a bootstrap parameter it neither fetches nor touches history or storage', async () => {
    for (const search of ['', '?', '?view=fleet', '?bootstrapx=1']) {
      const { log, calls, fetchFn } = recorder(() => Response.json({ token: token() }));
      const { win, storage, replaced } = windowWith(search, log);
      storage.values.set(STORAGE_KEY, 'existing');
      expect(await redeemBootstrapCode(win, fetchFn)).toBe(false);
      expect(calls).toEqual([]); expect(replaced).toEqual([]); expect(storage.values.get(STORAGE_KEY)).toBe('existing');
    }
  });

  test('a refused, failed or malformed exchange stores nothing and still strips the code', async () => {
    const responses: (() => Response)[] = [
      () => Response.json({ error: 'Bootstrap code invalid or expired' }, { status: 401 }),
      () => Response.json({ token: 'short' }),
      () => Response.json({ token: `${token()}\r\nX-Injected: 1` }),
      () => new Response('not json'),
      () => { throw new Error('network down'); },
    ];
    for (const response of responses) {
      const { log, fetchFn } = recorder(response);
      const { win, storage, replaced } = windowWith(`?bootstrap=${token()}`, log);
      expect(await redeemBootstrapCode(win, fetchFn)).toBe(false);
      expect(storage.values.has(STORAGE_KEY)).toBe(false); expect(replaced).toHaveLength(1);
    }
  });

  test('a malformed code is stripped but never sent', async () => {
    for (const bad of ['', 'short', `${token()}x`, `${token().slice(1)}!`]) {
      const { log, calls, fetchFn } = recorder(() => Response.json({ token: token() }));
      const { win, storage, replaced } = windowWith(`?bootstrap=${encodeURIComponent(bad)}`, log);
      expect(await redeemBootstrapCode(win, fetchFn)).toBe(false);
      expect(calls).toEqual([]); expect(replaced).toHaveLength(1); expect(storage.values.has(STORAGE_KEY)).toBe(false);
    }
  });
});
