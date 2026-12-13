import { test, expect } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { createOperatorSession, isTightenOnlyRoute, TIGHTEN_ONLY_ROUTES, withoutOperatorSecrets, OPERATOR_HEADER, OPERATOR_FRAGMENT_KEY } from '../src/operator-session';

test('only exact single-purpose emergency paths bypass the session guard', () => {
  expect(TIGHTEN_ONLY_ROUTES.size).toBe(5);
  for (const route of ['halt', 'fleet/disable', 'fleet/pause', 'agents/disable', 'agents/lock']) expect(isTightenOnlyRoute('/api/' + route)).toBe(true);
  for (const route of ['reset', 'command', 'paper/flatten', 'paper/cancel', 'paper/mainnet-order', 'fleet/start', 'agents/enable', 'halt/', 'HALT', 'halt?x=1', 'halt%2F']) {
    expect(isTightenOnlyRoute('/api/' + route)).toBe(false);
  }
});

// Tokens are generated at runtime; no token-shaped literal is committed.
const fixedRandom = (bytes: Buffer) => (size: number) => { expect(size).toBe(32); return bytes; };
const generated = () => { const bytes = randomBytes(32); return { session: createOperatorSession({}, fixedRandom(bytes)), token: bytes.toString('base64url') }; };

test('the header and fragment names are fixed', () => {
  expect(OPERATOR_HEADER).toBe('x-algory-operator'); expect(OPERATOR_FRAGMENT_KEY).toBe('operator');
});

test('a session without a supplied token generates a 43-character base64url token that verifies exactly', () => {
  const { session, token } = generated();
  expect(session.source).toBe('generated'); expect(token).toHaveLength(43); expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(session.verify(token)).toBe(true);
  for (const wrong of [null, undefined, '', token + 'x', token.slice(1), token.toUpperCase() === token ? token.toLowerCase() : token.toUpperCase()]) expect(session.verify(wrong)).toBe(false);
  expect(session.verify('a'.repeat(300))).toBe(false);
  expect(session.verify(123 as any)).toBe(false);
});

const digest = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

test('a configured digest cannot authorize a weak or malformed operator token', () => {
  for (const weak of ['a', 'ab'.repeat(32), '0123456789abcdef'.repeat(3), 'invalid!'.repeat(8), 'abcXYZ01234567'.repeat(3)]) {
    const session = createOperatorSession({ ALGORY_OPERATOR_TOKEN_SHA256: digest(weak) });
    expect(session.verify(weak)).toBe(false);
  }
});


test('a supplied digest authenticates only its original token', () => {
  for (const token of [randomBytes(32).toString('base64url'), randomBytes(32).toString('hex')]) {
    const env = { ALGORY_OPERATOR_TOKEN_SHA256: digest(token), OTHER: 'kept' };
    const session = createOperatorSession(env);
    expect(session.source).toBe('supplied'); expect(session.verify(token)).toBe(true);
    expect(session.verify(digest(token))).toBe(false); expect(session.verify(token.slice(1))).toBe(false);
    expect(Object.keys(env)).toEqual(['OTHER']); expect(env.OTHER).toBe('kept');
  }
});

test('plaintext is refused even with a digest and both keys are removed on failure', () => {
  const token = randomBytes(32).toString('base64url');
  for (const env of [{ ALGORY_OPERATOR_TOKEN: token }, { ALGORY_OPERATOR_TOKEN: token, ALGORY_OPERATOR_TOKEN_SHA256: digest(token) }, { algory_operator_token: token }, { ALGORY_OPERATOR_TOKEN: '' }]) {
    let message = '';
    try { createOperatorSession(env); } catch (error) { message = (error as Error).message; }
    expect(message.includes(token)).toBe(false);
    expect(message).toContain('ALGORY_OPERATOR_TOKEN is refused'); expect(message).toContain('ALGORY_OPERATOR_TOKEN_SHA256');
    expect(Object.keys(env)).toHaveLength(0);
  }
});

test('malformed and low-variety digests fail without echoing the value', () => {
  const hex = digest(randomBytes(32).toString('base64url'));
  for (const value of [hex.toUpperCase(), hex.slice(1), hex + 'a', 'z' + hex.slice(1), 'ab'.repeat(32)]) {
    const env = { ALGORY_OPERATOR_TOKEN_SHA256: value };
    let message = '';
    try { createOperatorSession(env); } catch (error) { message = (error as Error).message; }
    expect(message.includes(value)).toBe(false); expect(message).toContain('ALGORY_OPERATOR_TOKEN_SHA256');
    expect(Object.keys(env)).toHaveLength(0);
  }
});

test('child environment omits both keys case-insensitively without mutating the source', () => {
  const env = { PATH: 'p', ALGORY_OPERATOR_TOKEN: 'a', algory_operator_token_sha256: 'b', OTHER: 'o', EMPTY: undefined };
  expect(withoutOperatorSecrets(env)).toEqual({ PATH: 'p', OTHER: 'o' });
  expect(Object.keys(env)).toHaveLength(5);
});

test('the bootstrap URL is returned once for a generated token and never for a supplied token', () => {
  const { session, token } = generated();
  expect(session.takeBootstrapUrl(3000)).toBe(`http://127.0.0.1:3000/#operator=${token}`);
  expect(session.takeBootstrapUrl(3000)).toBeNull();
  expect(session.verify(token)).toBe(true);
  const supplied = createOperatorSession({ ALGORY_OPERATOR_TOKEN_SHA256: digest(randomBytes(32).toString('base64url')) });
  expect(supplied.takeBootstrapUrl(3000)).toBeNull(); expect(supplied.takeBootstrapUrl(3000)).toBeNull();
});

test('the banner shows the fragment URL only to an interactive terminal', () => {
  const interactive = generated();
  expect(interactive.session.bannerLine(4123, true)).toBe(`Operator session: http://127.0.0.1:4123/#operator=${interactive.token}`);
  expect(interactive.session.takeBootstrapUrl(4123)).toBeNull();
  const piped = generated();
  const line = piped.session.bannerLine(4123, false);
  expect(line).toBe('Operator session: token not shown because stdout is not a terminal. Start the dashboard with the launcher (Dashboard.cmd) or set ALGORY_OPERATOR_TOKEN_SHA256.');
  expect(line).not.toContain(piped.token); expect(line).not.toContain('#operator=');
  expect(piped.session.takeBootstrapUrl(4123)).toBeNull();
  expect(piped.session.verify(piped.token)).toBe(true);
});

test('a second interactive banner call never repeats the token', () => {
  const { session, token } = generated();
  session.bannerLine(4123, true);
  const again = session.bannerLine(4123, true);
  expect(again).not.toContain(token); expect(again).not.toContain('#operator=');
});

test('a supplied token is never printed in the banner', () => {
  const token = randomBytes(32).toString('base64url');
  const session = createOperatorSession({ ALGORY_OPERATOR_TOKEN_SHA256: digest(token) });
  expect(session.bannerLine(4123, true)).toBe('Operator session: launcher-supplied token in use');
  expect(session.bannerLine(4123, false)).toBe('Operator session: launcher-supplied token in use');
});

test('serializing a session never reveals the token', () => {
  const { session, token } = generated();
  expect(JSON.stringify(session)).toBe('{"source":"generated"}'); expect(String(session)).not.toContain(token);
  expect(JSON.stringify({ session })).not.toContain(token);
  const suppliedToken = randomBytes(32).toString('base64url');
  const supplied = createOperatorSession({ ALGORY_OPERATOR_TOKEN_SHA256: digest(suppliedToken) });
  expect(JSON.stringify(supplied)).not.toContain(suppliedToken); expect(String(supplied)).not.toContain(suppliedToken);
});

test('the default environment is process.env and the digest is removed after reading', () => {
  const previous = process.env.ALGORY_OPERATOR_TOKEN_SHA256;
  const token = randomBytes(32).toString('base64url');
  process.env.ALGORY_OPERATOR_TOKEN_SHA256 = digest(token);
  try {
    const session = createOperatorSession();
    expect(process.env.ALGORY_OPERATOR_TOKEN_SHA256).toBeUndefined(); expect('ALGORY_OPERATOR_TOKEN_SHA256' in process.env).toBe(false);
    expect(session.source).toBe('supplied'); expect(session.verify(token)).toBe(true);
  } finally { if (previous === undefined) delete process.env.ALGORY_OPERATOR_TOKEN_SHA256; else process.env.ALGORY_OPERATOR_TOKEN_SHA256 = previous; }
});

// Bootstrap fallback (plan 01-15, A3 failed): codes and browser tokens are minted at runtime and compared as booleans,
// so a failing assertion never prints a code or token.
const CODE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

test('a bootstrap code is 43 base64url characters and redeems once for a new browser token that verifies', () => {
  const { session, token } = generated();
  const code = session.mintBootstrapCode(1_000);
  expect(CODE_SHAPE.test(code)).toBe(true); expect(code === token).toBe(false);
  const browser = session.redeemBootstrapCode(code, 1_000 + 59_999);
  expect(typeof browser === 'string' && CODE_SHAPE.test(browser)).toBe(true);
  expect(browser === code || browser === token).toBe(false);
  expect(session.verify(browser)).toBe(true); expect(session.verify(token)).toBe(true);
  expect(session.redeemBootstrapCode(code, 1_000 + 59_999) === null).toBe(true);
  expect(session.verify(browser)).toBe(true);
});

test('a bootstrap code expires 60 seconds after minting and fails closed on a backwards clock', () => {
  const { session } = generated();
  const late = session.mintBootstrapCode(5_000);
  expect(session.redeemBootstrapCode(late, 5_000 + 60_000) === null).toBe(true);
  expect(session.redeemBootstrapCode(late, 5_000 + 1) === null).toBe(true);
  const early = session.mintBootstrapCode(5_000);
  expect(session.redeemBootstrapCode(early, 4_999) === null).toBe(true);
  const fresh = session.mintBootstrapCode();
  expect(session.redeemBootstrapCode(fresh) === null).toBe(false);
});

test('minting a new bootstrap code replaces the outstanding one', () => {
  const { session } = generated();
  const first = session.mintBootstrapCode(10_000), second = session.mintBootstrapCode(10_000);
  expect(first === second).toBe(false);
  expect(session.redeemBootstrapCode(first, 10_001) === null).toBe(true);
  expect(session.redeemBootstrapCode(second, 10_001) === null).toBe(false);
});

test('wrong, empty, non-string or oversized bootstrap codes are refused and leave the outstanding code usable', () => {
  const { session, token } = generated();
  const code = session.mintBootstrapCode(0);
  for (const bad of [randomBytes(32).toString('base64url'), '', code.slice(1), code + 'x', 'a'.repeat(257), code.padEnd(300, 'A'), 42, null, undefined, { code }, [code], token]) {
    expect(session.redeemBootstrapCode(bad, 1) === null).toBe(true);
  }
  expect(session.redeemBootstrapCode(code, 1) === null).toBe(false);
  expect(session.redeemBootstrapCode(randomBytes(32).toString('base64url'), 1) === null).toBe(true);
  const unminted = generated().session;
  expect(unminted.redeemBootstrapCode(randomBytes(32).toString('base64url'), 1) === null).toBe(true);
});

test('a bootstrap code never passes verify, before or after redemption', () => {
  const { session } = generated();
  const code = session.mintBootstrapCode(0);
  expect(session.verify(code)).toBe(false);
  session.redeemBootstrapCode(code, 1);
  expect(session.verify(code)).toBe(false);
  const supplied = createOperatorSession({ ALGORY_OPERATOR_TOKEN_SHA256: digest(randomBytes(32).toString('base64url')) });
  const suppliedCode = supplied.mintBootstrapCode(0);
  expect(supplied.verify(suppliedCode)).toBe(false);
  expect(supplied.verify(supplied.redeemBootstrapCode(suppliedCode, 1))).toBe(true);
});

test('at most 8 redeemed browser tokens are kept; a ninth drops the oldest', () => {
  const { session, token } = generated();
  const browsers: string[] = [];
  for (let i = 0; i < 9; i++) browsers.push(session.redeemBootstrapCode(session.mintBootstrapCode(i), i)!);
  expect(new Set(browsers).size).toBe(9);
  expect(session.verify(browsers[0])).toBe(false);
  for (let i = 1; i < 9; i++) expect({ i, ok: session.verify(browsers[i]) }).toEqual({ i, ok: true });
  expect(session.verify(token)).toBe(true);
});

test('serializing a session with outstanding codes and browser tokens still shows only the source', () => {
  const { session, token } = generated();
  const browser = session.redeemBootstrapCode(session.mintBootstrapCode(0), 1)!;
  const pending = session.mintBootstrapCode(2);
  expect(JSON.stringify(session)).toBe('{"source":"generated"}');
  for (const secret of [token, browser, pending]) { expect(String(session).includes(secret)).toBe(false); expect(JSON.stringify({ session }).includes(secret)).toBe(false); }
});

test('minting and redeeming never print anything and leave the banner unchanged', () => {
  const lines: unknown[][] = [];
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  for (const name of Object.keys(original) as (keyof typeof original)[]) console[name] = (...args: unknown[]) => { lines.push(args); };
  try {
    const { session } = generated();
    session.redeemBootstrapCode(session.mintBootstrapCode(0), 1); session.redeemBootstrapCode('wrong', 1);
    expect(session.bannerLine(4123, false)).toBe('Operator session: token not shown because stdout is not a terminal. Start the dashboard with the launcher (Dashboard.cmd) or set ALGORY_OPERATOR_TOKEN_SHA256.');
  } finally { Object.assign(console, original); }
  expect(lines.length).toBe(0);
});
