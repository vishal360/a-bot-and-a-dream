import { test, expect } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { createOperatorSession, OPERATOR_HEADER, OPERATOR_FRAGMENT_KEY } from '../src/operator-session';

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

test('a session with a valid supplied base64url or hex token verifies it and reports the supplied source', () => {
  for (const token of [randomBytes(32).toString('base64url'), randomBytes(32).toString('hex'), randomBytes(48).toString('base64url')]) {
    const session = createOperatorSession({ ALGORY_OPERATOR_TOKEN: token });
    expect(session.source).toBe('supplied'); expect(session.verify(token)).toBe(true); expect(session.verify(token.slice(1))).toBe(false);
  }
});

test('a weak or malformed supplied token fails startup with a message that names the variable but not the value', () => {
  const b64 = randomBytes(32).toString('base64url'), hex = randomBytes(32).toString('hex');
  const weak = [b64.slice(0, 42), hex.slice(0, 63), b64.slice(0, 42) + '!', b64.slice(0, 40) + '+/=', 'ab'.repeat(40), '0123456789'.slice(0, 9).repeat(8), 'x'.repeat(300)];
  for (const token of weak) {
    const env: Record<string, string | undefined> = { ALGORY_OPERATOR_TOKEN: token };
    let message = '';
    try { createOperatorSession(env); } catch (error) { message = (error as Error).message; }
    expect(message).toContain('ALGORY_OPERATOR_TOKEN'); expect(message).not.toContain(token);
    expect('ALGORY_OPERATOR_TOKEN' in env).toBe(false);
  }
});

test('the bootstrap URL is returned once for a generated token and never for a supplied token', () => {
  const { session, token } = generated();
  expect(session.takeBootstrapUrl(3000)).toBe(`http://127.0.0.1:3000/#operator=${token}`);
  expect(session.takeBootstrapUrl(3000)).toBeNull();
  expect(session.verify(token)).toBe(true);
  const supplied = createOperatorSession({ ALGORY_OPERATOR_TOKEN: randomBytes(32).toString('base64url') });
  expect(supplied.takeBootstrapUrl(3000)).toBeNull(); expect(supplied.takeBootstrapUrl(3000)).toBeNull();
});

test('the banner shows the fragment URL only to an interactive terminal', () => {
  const interactive = generated();
  expect(interactive.session.bannerLine(4123, true)).toBe(`Operator session: http://127.0.0.1:4123/#operator=${interactive.token}`);
  expect(interactive.session.takeBootstrapUrl(4123)).toBeNull();
  const piped = generated();
  const line = piped.session.bannerLine(4123, false);
  expect(line).toBe('Operator session: token not shown because stdout is not a terminal. Start the dashboard with the launcher (Dashboard.cmd) or set ALGORY_OPERATOR_TOKEN.');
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
  const session = createOperatorSession({ ALGORY_OPERATOR_TOKEN: token });
  expect(session.bannerLine(4123, true)).toBe('Operator session: launcher-supplied token in use');
  expect(session.bannerLine(4123, false)).toBe('Operator session: launcher-supplied token in use');
});

test('serializing a session never reveals the token', () => {
  const { session, token } = generated();
  expect(JSON.stringify(session)).toBe('{"source":"generated"}'); expect(String(session)).not.toContain(token);
  expect(JSON.stringify({ session })).not.toContain(token);
  const suppliedToken = randomBytes(32).toString('base64url');
  const supplied = createOperatorSession({ ALGORY_OPERATOR_TOKEN: suppliedToken });
  expect(JSON.stringify(supplied)).not.toContain(suppliedToken); expect(String(supplied)).not.toContain(suppliedToken);
});

test('reading a supplied token deletes it from the given environment object', () => {
  const env: Record<string, string | undefined> = { ALGORY_OPERATOR_TOKEN: randomBytes(32).toString('base64url'), OTHER: 'kept' };
  createOperatorSession(env);
  expect('ALGORY_OPERATOR_TOKEN' in env).toBe(false); expect(env.OTHER).toBe('kept');
});

test('the default environment is process.env and the token is removed from it after reading', () => {
  const previous = process.env.ALGORY_OPERATOR_TOKEN;
  const token = randomBytes(32).toString('base64url');
  process.env.ALGORY_OPERATOR_TOKEN = token;
  try {
    const session = createOperatorSession();
    expect(process.env.ALGORY_OPERATOR_TOKEN).toBeUndefined(); expect('ALGORY_OPERATOR_TOKEN' in process.env).toBe(false);
    expect(session.source).toBe('supplied'); expect(session.verify(token)).toBe(true);
  } finally { if (previous === undefined) delete process.env.ALGORY_OPERATOR_TOKEN; else process.env.ALGORY_OPERATOR_TOKEN = previous; }
});
