// Isolation: fake window and storage objects only; tokens are generated at runtime and never written to disk.
import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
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
