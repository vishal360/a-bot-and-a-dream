import { describe, expect, test } from 'bun:test';
import { LighterTestnetAdapter, LIGHTER_TESTNET_ORIGIN, LIGHTER_TX_NOT_FOUND_CODES, type LighterTestnetWasm, type TestnetAdapterOptions } from '../src/lighter-testnet-adapter';

const fakeKey = 'FAKE_TEST_KEY_NEVER_REAL';
const market = { market_id: 4096, size_decimals: 5, price_decimals: 1 };
const order = () => ({ market, clientOrderIndex: 123, side: 'buy' as const, quantity: '0.0123', worstPrice: '3150.2', reduceOnly: false, nonce: 42, orderType: 'market' as const });
function fixture(reply: unknown = { code: 200, tx_hash: '0xfakehash' }) {
  const calls: { fn: string; args: unknown[] }[] = [], http: { url: string; init?: RequestInit }[] = [];
  const signer: LighterTestnetWasm = {
    CreateClient(...args) { calls.push({ fn: 'client', args }); return {}; },
    SignCreateOrder(...args) { calls.push({ fn: 'order', args }); return { txType: 14, txInfo: '{"signed":"fake"}' }; },
    SignCancelOrder(...args) { calls.push({ fn: 'cancel', args }); return { txType: 15, txInfo: '{"cancel":"fake"}' }; },
  };
  const options: TestnetAdapterOptions = { sessionOptIn: true, environment: 'testnet', chainId: 300, privateKey: fakeKey, keyIndex: 4, accountIndex: 77,
    signer, request: (async (url: RequestInfo | URL, init?: RequestInit) => { http.push({ url: String(url), init }); return new Response(JSON.stringify(reply)); }) as unknown as typeof fetch };
  return { calls, http, signer, options, adapter: () => new LighterTestnetAdapter(options) };
}

describe('isolated testnet WASM transport', () => {
  test('construction has explicit opt-in, fixed environment, and offline CreateClient contract', () => {
    const f = fixture(); expect(f.calls).toEqual([]); expect(f.http).toEqual([]);
    f.adapter(); expect(f.calls).toEqual([{ fn: 'client', args: ['', fakeKey, 300, 4, 77] }]); expect(f.http).toEqual([]);
    for (const bad of [{ sessionOptIn: false }, { environment: 'mainnet' }, { chainId: 304 }, { url: LIGHTER_TESTNET_ORIGIN }, { baseURL: 'https://mainnet.zklighter.elliot.ai' }, { timeoutMs: 0 }, { timeoutMs: 30001 }, { keyIndex: 3 }]) {
      expect(() => new LighterTestnetAdapter({ ...f.options, ...bad } as any)).toThrow();
    }
  });
  test('market IOC uses exact integer units, explicit worstprice, nonce, expiry zero, all official positional fields', async () => {
    const f = fixture(), a = f.adapter();
    expect(await a.submitIoc(order())).toEqual({ status: 'accepted', txHash: '0xfakehash' });
    expect(f.calls[1]).toEqual({ fn: 'order', args: [4096, 123, 1230, 31502, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 42, 4, 77] });
    const h = f.http[0]; expect(h.url).toBe(LIGHTER_TESTNET_ORIGIN + '/api/v1/sendTx');
    expect(h.init?.method).toBe('POST'); expect(h.init?.redirect).toBe('error'); expect(h.init?.credentials).toBe('omit');
    expect(h.init?.signal).toBeInstanceOf(AbortSignal);
    expect(String(h.init?.body)).toBe('tx_type=14&tx_info=%7B%22signed%22%3A%22fake%22%7D');
    expect(JSON.stringify(f.http)).not.toContain(fakeKey);
  });
  test('sell reduce-only limit IOC and cancel preserve official arguments', async () => {
    const f = fixture(), a = f.adapter();
    await a.submitIoc({ ...order(), side: 'sell', reduceOnly: true, orderType: 'limit' });
    expect(f.calls[1].args.slice(4, 10)).toEqual([1, 0, 0, 1, 0, 0]);
    await a.cancelOrder(4096, 9007199254740991, 43);
    expect(f.calls[2]).toEqual({ fn: 'cancel', args: [4096, 9007199254740991, 0, 43, 4, 77] });
  });
  test('rejects invalid precision, float inputs, nonpositive values, and unsafe integers before signing or fetching', () => {
    const f = fixture(), a = f.adapter();
    for (const bad of [{ quantity: '0.000001' }, { quantity: '0.1' + '0'.repeat(30) + '1' }, { quantity: '0' }, { quantity: 0.1 }, { quantity: '1e-4' }, { worstPrice: '3150.251' }, { worstPrice: '-1' }, { worstPrice: '9007199254740992' }, { nonce: -1 }, { nonce: Number.MAX_SAFE_INTEGER + 1 }, { clientOrderIndex: 2 ** 48 }, { reduceOnly: undefined }, { timeInForce: 1 }, { orderExpiry: 99 }, { triggerPrice: '1' }, { market: { ...market, size_decimals: 9 } }]) {
      expect(() => a.submitIoc({ ...order(), ...bad } as any)).toThrow();
    }
    expect(f.calls.length).toBe(1); expect(f.http.length).toBe(0);
  });
  test('rejects unbound market 1 and wrong BTC signing scales before signing or dispatch', () => {
    const f = fixture(), adapter = f.adapter();
    for (const invalid of [{ ...market, market_id: 1 }, { ...market, size_decimals: 4 }, { ...market, price_decimals: 2 }]) {
      expect(() => adapter.submitIoc({ ...order(), market: invalid })).toThrow();
    }
    expect(() => adapter.cancelOrder(1, 123, 43)).toThrow();
    expect(f.calls.map(c => c.fn)).toEqual(['client']);
    expect(f.http).toEqual([]);
  });
  test('acceptance requires code 200 and tx hash; venue refusal is not confirmed execution', async () => {
    for (const reply of [{ code: 200 }, { code: 200, tx_hash: '' }, { code: '200', tx_hash: 'fake' }, { code: 200, tx_hash: {} }]) {
      expect((await fixture(reply).adapter().submitIoc(order())).status).toBe('unknown');
    }
    expect(await fixture({ code: 21111, message: fakeKey }).adapter().submitIoc(order())).toEqual({ status: 'rejected', reason: 'Venue rejected transaction' });
  });
  test('transport errors and malformed responses are generic unknown, never retried', async () => {
    const f = fixture(); let count = 0;
    f.options.request = (async () => { count++; throw new Error(fakeKey); }) as unknown as typeof fetch;
    const result = await f.adapter().submitIoc(order());
    expect(result.status).toBe('unknown'); expect(JSON.stringify(result)).not.toContain(fakeKey); expect(count).toBe(1);
    for (const response of [new Response('oops'), new Response('{}', { status: 502 }), new Response('null')]) {
      const g = fixture(); g.options.request = (async () => response) as unknown as typeof fetch;
      expect((await g.adapter().submitIoc(order())).status).toBe('unknown');
    }
  });
  test('signer and initialization errors never expose keys, and signing failures do not send', async () => {
    const f = fixture(); f.signer.CreateClient = () => { throw new Error(fakeKey); };
    expect(() => f.adapter()).toThrow('Testnet signer initialization failed');
    const g = fixture(); g.signer.SignCreateOrder = () => ({ error: fakeKey });
    await expect(g.adapter().submitIoc(order())).rejects.toThrow('Testnet transaction signing failed'); expect(g.http).toEqual([]);
    const h = fixture(); h.signer.SignCancelOrder = () => { throw new Error(fakeKey); };
    await expect(h.adapter().cancelOrder(4096, 2, 3)).rejects.toThrow('Testnet transaction signing failed'); expect(h.http).toEqual([]);
  });
  test('refuses a signed envelope for another operation before transport', async () => {
    const f = fixture(), adapter = f.adapter();
    f.signer.SignCreateOrder = () => ({ txType: 15, txInfo: '{"fixture":"cancel"}' });
    f.signer.SignCancelOrder = () => ({ txType: 14, txInfo: '{"fixture":"create"}' });
    await expect(adapter.submitIoc(order())).rejects.toThrow('Testnet transaction signing failed');
    await expect(adapter.cancelOrder(4096, 2, 43)).rejects.toThrow('Testnet transaction signing failed');
    expect(f.http).toEqual([]);
  });
  test('create and cancel enforce the inclusive Lighter nonce limit before signing', async () => {
    const f = fixture(), adapter = f.adapter();
    expect(() => adapter.submitIoc({ ...order(), nonce: 2 ** 48 })).toThrow();
    expect(() => adapter.cancelOrder(4096, 123, 2 ** 48)).toThrow();
    expect(f.calls.map(call => call.fn)).toEqual(['client']);
    expect(f.http).toHaveLength(0);
    expect((await adapter.submitIoc({ ...order(), nonce: 2 ** 48 - 1 })).status).toBe('accepted');
    expect((await adapter.cancelOrder(4096, 123, 2 ** 48 - 1)).status).toBe('accepted');
  });
  test('nonce read has fixed endpoint and validates safe numeric/string nonce', async () => {
    for (const nonce of [0, 123, '123', 2 ** 48 - 1, String(2 ** 48 - 1)]) {
      const f = fixture({ code: 200, nonce }); expect(await f.adapter().nextNonce()).toBe(Number(nonce));
      expect(f.http[0].url).toBe(LIGHTER_TESTNET_ORIGIN + '/api/v1/nextNonce?account_index=77&api_key_index=4');
    }
    for (const nonce of [-1, 1.2, '1e2', 2 ** 48, String(2 ** 48), '9007199254740992', null, {}, undefined]) {
      await expect(fixture({ code: 200, nonce }).adapter().nextNonce()).rejects.toThrow('Testnet nonce unavailable');
    }
  });
  test('metadata reader binds the chain-300 BTC perpetual and uses only explicit signing scales', async () => {
    const btc = { market_id: 4096, size_decimals: 5, price_decimals: 1 };
    const row = { ...btc, symbol: 'BTC', market_type: 'perp', status: 'active', supported_size_decimals: 1, supported_price_decimals: 0 };
    const f = fixture({ code: 200, order_book_details: [row] }), adapter = f.adapter();
    expect(await adapter.readMarketMetadata(4096)).toEqual(btc);
    expect(f.http[0].url).toBe('https://api.testnet.lighter.xyz/api/v1/orderBookDetails');
    await expect(adapter.readMarketMetadata(1)).rejects.toThrow('Testnet market metadata unavailable');
    for (const rows of [[], [row, row], [{ ...row, symbol: 'ETH' }], [{ ...row, market_type: 'spot' }],
      [{ ...row, status: 'inactive' }], [{ ...row, size_decimals: undefined }], [{ ...row, price_decimals: '1' }],
      [{ ...row, price_decimals: 2 }]]) {
      await expect(fixture({ code: 200, order_book_details: rows }).adapter().readMarketMetadata(4096)).rejects.toThrow('Testnet market metadata unavailable');
    }
  });
  test('stream response budget rejects over 2 MiB before concat and cancels reader', async () => {
    const f = fixture(); let canceled = false, reads = 0;
    f.options.request = (async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { reads++; controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel() { canceled = true; },
    }))) as unknown as typeof fetch;
    expect((await f.adapter().submitIoc(order())).status).toBe('unknown');
    expect(canceled).toBe(true); expect(reads).toBeLessThanOrEqual(4);
    const g = fixture(); let bodyCanceled = false; g.options.timeoutMs = 100;
    g.options.request = (async () => new Response(new ReadableStream<Uint8Array>({ cancel() { bodyCanceled = true; } }))) as unknown as typeof fetch;
    expect((await g.adapter().submitIoc(order())).status).toBe('unknown'); expect(bodyCanceled).toBe(true);
  });
  test('bounded timeout returns unknown without retry even when injected fetch ignores abort', async () => {
    const f = fixture(); let count = 0; f.options.timeoutMs = 100;
    f.options.request = (() => { count++; return new Promise<Response>(() => {}); }) as unknown as typeof fetch;
    expect((await f.adapter().submitIoc(order())).status).toBe('unknown'); expect(count).toBe(1);
  });
  test('per-dispatch lease fence runs immediately before signing and fetch for create and cancel', async () => {
    for (const cancel of [false, true]) {
      const f = fixture(), a = f.adapter(), events: string[] = [];
      const original = cancel ? f.signer.SignCancelOrder : f.signer.SignCreateOrder;
      const wrap = (...args: any[]) => { events.push('sign'); return (original as any)(...args); };
      if (cancel) f.signer.SignCancelOrder = wrap; else f.signer.SignCreateOrder = wrap;
      let checks = 0;
      const fence = () => { events.push('fence'); checks++; };
      const result = cancel ? await a.cancelOrder(4096, 2, 3, fence) : await a.submitIoc(order(), fence);
      expect(result.status).toBe('accepted'); expect(checks).toBe(2); expect(events).toEqual(['fence', 'sign', 'fence']); expect(f.http.length).toBe(1);
    }
  });
  test('lease revoked before signing or during signing never dispatches or exposes fence error', async () => {
    const f = fixture(), a = f.adapter();
    await expect(a.submitIoc(order(), () => { throw new Error(fakeKey); })).rejects.toThrow('Testnet transaction signing failed');
    expect(f.calls.length).toBe(1); expect(f.http).toEqual([]);
    for (const cancel of [false, true]) {
      const g = fixture(); let current = true;
      const sign = () => { current = false; return { txType: cancel ? 15 : 14, txInfo: 'fake' }; };
      if (cancel) g.signer.SignCancelOrder = sign; else g.signer.SignCreateOrder = sign;
      const b = g.adapter(), fence = () => { if (!current) throw new Error(fakeKey); };
      const result = cancel ? await b.cancelOrder(4096, 2, 3, fence) : await b.submitIoc(order(), fence);
      expect(result.status).toBe('unknown'); expect(JSON.stringify(result)).not.toContain(fakeKey); expect(g.http).toEqual([]);
    }
  });
  test('overlapping submissions are blocked, without an automatic nonce allocator', async () => {
    const f = fixture(); let release!: (r: Response) => void;
    f.options.request = (() => new Promise<Response>(resolve => { release = resolve; })) as unknown as typeof fetch;
    const a = f.adapter(), pending = a.submitIoc(order());
    await expect(a.cancelOrder(4096, 2, 43)).rejects.toThrow('Concurrent testnet submission forbidden');
    release(new Response('{"code":200,"tx_hash":"fake"}')); await pending;
    expect(f.calls.length).toBe(2);
  });
});

const signedHash = '0xsignedhash01';
/** Fake signer variant that also returns the signed transaction hash, as the official signer result does. */
function hashed(reply: unknown = { code: 200, tx_hash: signedHash }, { txHash }: { txHash?: unknown } = { txHash: signedHash }) {
  const f = fixture(reply);
  f.signer.SignCreateOrder = (...args) => { f.calls.push({ fn: 'order', args }); return { txType: 14, txInfo: '{"signed":"fake"}', txHash }; };
  f.signer.SignCancelOrder = (...args) => { f.calls.push({ fn: 'cancel', args }); return { txType: 15, txInfo: '{"cancel":"fake"}', txHash }; };
  return f;
}

describe('signed transaction hash hook', () => {
  test('beforeSend receives the signed hash before sendTx for create and cancel', async () => {
    for (const cancel of [false, true]) {
      const f = hashed(), a = f.adapter(), seen: { hash: string; sentBefore: number }[] = [];
      const hook = (hash: string) => { seen.push({ hash, sentBefore: f.http.length }); };
      const result = cancel ? await a.cancelOrder(4096, 2, 3, undefined, hook) : await a.submitIoc(order(), undefined, hook);
      expect(result).toEqual({ status: 'accepted', txHash: signedHash });
      expect(seen).toEqual([{ hash: signedHash, sentBefore: 0 }]);
      expect(f.http.map(h => h.url)).toEqual([LIGHTER_TESTNET_ORIGIN + '/api/v1/sendTx']);
      expect(JSON.stringify(f.http)).not.toContain(fakeKey);
    }
  });
  test('hook order is fence, sign, hook, fence before fetch', async () => {
    const f = hashed(), a = f.adapter(), events: string[] = [];
    const original = f.signer.SignCreateOrder;
    f.signer.SignCreateOrder = (...args: any[]) => { events.push('sign'); return (original as any)(...args); };
    expect((await a.submitIoc(order(), () => { events.push('fence'); }, () => { events.push('hook'); })).status).toBe('accepted');
    expect(events).toEqual(['fence', 'sign', 'hook', 'fence']);
  });
  test('missing or malformed signed hash refuses to send when the hook is present', async () => {
    for (const txHash of [undefined, null, '', 'bad hash', 'x'.repeat(257), 12, {}, '0x/../a']) {
      const f = hashed(undefined, { txHash }); let called = false;
      await expect(f.adapter().submitIoc(order(), undefined, () => { called = true; })).rejects.toThrow('Testnet transaction signing failed');
      expect(called).toBe(false); expect(f.http).toEqual([]);
    }
  });
  test('a throwing hook sends nothing and does not leak its error', async () => {
    for (const cancel of [false, true]) {
      const f = hashed(), a = f.adapter(), hook = () => { throw new Error(fakeKey); };
      const pending = cancel ? a.cancelOrder(4096, 2, 3, undefined, hook) : a.submitIoc(order(), undefined, hook);
      await expect(pending).rejects.toThrow('Testnet transaction signing failed');
      await pending.catch(e => expect(String(e)).not.toContain(fakeKey));
      expect(f.http).toEqual([]);
    }
  });
  test('accepted response with a different tx_hash is unknown', async () => {
    for (const reply of [{ code: 200, tx_hash: '0xotherhash' }, { code: 200, tx_hash: signedHash.toUpperCase() }]) {
      const f = hashed(reply);
      expect(await f.adapter().submitIoc(order(), undefined, () => {})).toEqual({ status: 'unknown', reason: 'Transaction outcome unknown; reconcile before any further action' });
    }
    expect(await hashed({ code: 21111 }).adapter().submitIoc(order(), undefined, () => {})).toEqual({ status: 'rejected', reason: 'Venue rejected transaction' });
  });
  test('without the hook a differing signer hash keeps the existing behavior', async () => {
    expect(await hashed({ code: 200, tx_hash: '0xfakehash' }).adapter().submitIoc(order())).toEqual({ status: 'accepted', txHash: '0xfakehash' });
    expect(await hashed({ code: 200, tx_hash: '0xfakehash' }, {}).adapter().submitIoc(order())).toEqual({ status: 'accepted', txHash: '0xfakehash' });
  });
});

describe('transaction lookup by hash', () => {
  const lookup = (respond: () => Response | Promise<Response>, timeoutMs?: number) => {
    const f = fixture(); let count = 0;
    f.options.request = (async (url: RequestInfo | URL, init?: RequestInit) => { count++; f.http.push({ url: String(url), init }); return respond(); }) as unknown as typeof fetch;
    if (timeoutMs !== undefined) f.options.timeoutMs = timeoutMs;
    return { f, adapter: f.adapter(), count: () => count };
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  test('found requires HTTP 200, code 200, exact hash and an integer status', async () => {
    const l = lookup(() => json({ code: 200, hash: signedHash, status: 7, nonce: 42 }));
    expect(await l.adapter.lookupTransaction(signedHash)).toEqual({ state: 'found', txHash: signedHash, status: 7 });
    expect(l.f.http.map(h => h.url)).toEqual(['https://api.testnet.lighter.xyz/api/v1/tx?by=hash&value=0xsignedhash01']);
    const init = l.f.http[0].init;
    expect(init?.method).toBeUndefined(); expect(init?.redirect).toBe('error'); expect(init?.credentials).toBe('omit'); expect(init?.body).toBeUndefined();
    expect(JSON.stringify(l.f.http)).not.toContain(fakeKey);
    expect(l.f.calls.map(c => c.fn)).toEqual(['client']);
    expect(await lookup(() => json({ code: 200, hash: signedHash, status: 0 })).adapter.lookupTransaction(signedHash)).toEqual({ state: 'found', txHash: signedHash, status: 0 });
  });
  test('HTTP 400 is unreadable, never not-found, until a not-found code is pinned from recorded testnet evidence', async () => {
    expect(LIGHTER_TX_NOT_FOUND_CODES.size).toBe(0);
    for (const code of [21500, 400, 429, 1]) {
      expect(await lookup(() => json({ code, message: 'not found' }, 400)).adapter.lookupTransaction(signedHash)).toEqual({ state: 'unreadable', txHash: signedHash });
    }
  });
  test('everything else is unreadable and never throws', async () => {
    const cases: (() => Response | Promise<Response>)[] = [
      () => json({ code: 200, hash: '0xotherhash', status: 1 }),
      () => json({ code: 200, hash: signedHash }),
      () => json({ code: 200, hash: signedHash, status: 1.5 }),
      () => json({ code: 200, hash: signedHash, status: '1' }),
      () => json({ code: 200, hash: signedHash, status: 2 ** 63 }),
      () => json({ code: 21500, hash: signedHash, status: 1 }),
      () => json({ code: 200, message: 'x' }, 400),
      () => json({ code: '21500' }, 400),
      () => json([1], 400),
      () => json({ code: 21500 }, 404),
      () => json({ code: 21500 }, 500),
      () => json({ code: 200, hash: signedHash, status: 1 }, 201),
      () => new Response('not json'),
      () => new Response('not json', { status: 400 }),
      () => new Response(new Uint8Array([0xff, 0xfe])),
      () => new Response(new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); } })),
      () => { throw new Error(fakeKey); },
    ];
    for (const respond of cases) {
      const l = lookup(respond), result = await l.adapter.lookupTransaction(signedHash);
      expect(result).toEqual({ state: 'unreadable', txHash: signedHash }); expect(l.count()).toBe(1);
    }
  });
  test('timeout is unreadable without retry, even when fetch ignores abort', async () => {
    const f = fixture(); let count = 0; f.options.timeoutMs = 100;
    f.options.request = (() => { count++; return new Promise<Response>(() => {}); }) as unknown as typeof fetch;
    expect(await f.adapter().lookupTransaction(signedHash)).toEqual({ state: 'unreadable', txHash: signedHash }); expect(count).toBe(1);
  });
  test('invalid hash throws before any fetch', async () => {
    for (const bad of ['', 'a b', 'x'.repeat(257), '0x&value=1', '../tx', 12, null, undefined]) {
      const l = lookup(() => json({ code: 200 }));
      await expect(l.adapter.lookupTransaction(bad as any)).rejects.toThrow('Invalid transaction hash');
      expect(l.count()).toBe(0);
    }
  });
  test('lookup does not take the submission busy flag', async () => {
    const f = fixture(); let release!: (r: Response) => void;
    f.options.request = ((url: RequestInfo | URL) => String(url).includes('/api/v1/sendTx')
      ? new Promise<Response>(resolve => { release = resolve; })
      : Promise.resolve(new Response(JSON.stringify({ code: 200, hash: signedHash, status: 3 })))) as unknown as typeof fetch;
    const a = f.adapter(), pending = a.submitIoc(order());
    expect(await a.lookupTransaction(signedHash)).toEqual({ state: 'found', txHash: signedHash, status: 3 });
    release(new Response('{"code":200,"tx_hash":"fake"}')); expect((await pending).status).toBe('accepted');
  });
});
