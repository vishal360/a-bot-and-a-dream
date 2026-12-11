import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';

// All inputs are pinned public release artifacts or source text. No download step.
const pins = {
  'lighter-signer.wasm': '5bae8422b24b3a1f164b4a38cb3235d982fb7086840a7a88824079dab151c15c',
  'wasm_exec.js': '0c949f4996f9a89698e4b5c586de32249c3b69b7baadb64d220073cc04acba14',
  'lighter_poseidon.rs': '001169b18e33e074a315e096c658dfb2e28ed7307f1ae378ce7447fb15d06924',
};
const field = 0xffffffff00000001n;
// SEC2 secp256k1 generator (public key for the public test scalar 1).
const publicKey = createPublicKey({ format: 'jwk', key: {
  kty: 'EC', crv: 'secp256k1',
  x: Buffer.from('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'hex').toString('base64url'),
  y: Buffer.from('483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8', 'hex').toString('base64url'),
} });

function readConstants(source, name, length) {
  const declaration = source.split('const ' + name + ':')[1];
  const array = declaration.split(' = [')[1].split('];')[0];
  const values = array.match(/0x[\da-f]+|\d+/g).map(BigInt);
  assert.equal(values.length, length);
  return values;
}

// Independent BigInt translation of the Rust prover's apply_mat4 / external_linear_layer.
function mix(state) {
  const mixed = [];
  for (let i = 0; i < 12; i += 4) {
    const [a, b, c, d] = state.slice(i, i + 4);
    const sum = a + b + c + d;
    mixed.push(sum + a + 2n * b, sum + b + 2n * c, sum + c + 2n * d, sum + d + 2n * a);
  }
  return mixed.map((v, i) => {
    const col = i % 4;
    return (v + mixed[col] + mixed[col + 4] + mixed[col + 8]) % field;
  });
}

function makeHash(source) {
  const external = readConstants(source, 'LIGHTER_EXTERNAL_CONSTANTS', 96);
  const internal = readConstants(source, 'LIGHTER_INTERNAL_CONSTANTS', 22);
  const diagonal = readConstants(source, 'LIGHTER_MATRIX_DIAG_12', 12);
  function fullRound(state, round) {
    return mix(state.map((v, lane) => (v + external[12 * round + lane]) ** 7n % field));
  }
  return function hash(elements) {
    let state = Array(12).fill(0n);
    for (let i = 0; i < elements.length; i += 8) {
      const chunk = elements.slice(i, i + 8).map(BigInt);
      state.splice(0, chunk.length, ...chunk);
      state = mix(state);
      for (let r = 0; r < 4; r++) state = fullRound(state, r);
      for (const constant of internal) {
        state[0] = (state[0] + constant) ** 7n % field;
        const sum = state.reduce((a, b) => a + b);
        state = state.map((v, lane) => (sum + v * diagonal[lane]) % field);
      }
      for (let r = 4; r < 8; r++) state = fullRound(state, r);
    }
    return state.slice(0, 5);
  };
}

function digestBytes(hash, preimage) {
  const digest = Buffer.alloc(40);
  hash(preimage).forEach((limb, i) => digest.writeBigUInt64LE(limb, i * 8));
  return digest;
}

function checkSignature(digest, signature) {
  const message = Buffer.concat([Buffer.from('\x19Ethereum Signed Message:\n40'), digest]);
  return verifySignature('keccak-256', message, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature);
}

// Expected inputs are literals from the two independently verified expired chain-300 fixtures.
const common = { AccountIndex: 77, ApiKeyIndex: 4, MarketIndex: 1, ExpiredAt: 1700000599000, L2TxAttributes: null };
const createFixture = {
  type: 14, fields: { ...common, Nonce: 42, ClientOrderIndex: 12345, BaseAmount: 1250, Price: 50007,
    IsAsk: 1, Type: 0, TimeInForce: 0, ReduceOnly: 1, TriggerPrice: 0, OrderExpiry: 0 },
  preimage: [300, 14, 42, 1700000599000, 77, 4, 1, 12345, 1250, 50007, 1, 0, 0, 1, 0, 0],
  fixedDigest: '8a3bb5265e25338b6fbc7abf4a19ed856a57a3e527d4eab5ca4a15bc25fb3cb7e8019300d52e9afe',
};
const cancelFixture = {
  type: 15, fields: { ...common, Nonce: 43, Index: 12345 },
  preimage: [300, 15, 43, 1700000599000, 77, 4, 1, 12345],
  fixedDigest: '9c5e53c3c1bf87e704b47c4771cfd9b7b8471a975c63c89168591a2c6cb7a3985cbcee09de68856d',
};

// Change only the signed MarketIndex (preimage element 6) for the current adapter market.
function forBoundBtcMarket(fixture, fixedDigest) {
  return { ...fixture, fields: { ...fixture.fields, MarketIndex: 4096 },
    preimage: fixture.preimage.with(6, 4096), fixedDigest };
}
const btcCreate = forBoundBtcMarket(createFixture, 'e2eb83f861f8249f822f6e8c5b9bec8fe47780bb9b48d922f4eac2ca7bb86bcb907b9f83537892fb');
const btcCancel = forBoundBtcMarket(cancelFixture, '5e95b7592bfc8ca5c9dd40f67abcc1a6fe983c6a188ae5226668c7bc4c1f1a0453b19a8a3d64b60c');

function verifySignedInfo(hash, txInfo, { fields, preimage, fixedDigest }) {
  const { Sig, ...echo } = JSON.parse(txInfo);
  assert.deepEqual(echo, fields);
  const expected = digestBytes(hash, preimage);
  assert.equal(expected.toString('hex'), fixedDigest, 'independent digest regression');
  const signature = Buffer.from(Sig, 'base64');
  assert.equal(signature.length, 64);
  const halfOrder = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
  const s = BigInt('0x' + signature.subarray(32).toString('hex'));
  assert(s > 0n && s <= halfOrder, 'expected canonical low-s ECDSA signature');
  assert(checkSignature(expected, signature), 'ECDSA signature mismatch');
  // Change each signed field in isolation, including testnet -> mainnet chain ID.
  for (const index of preimage.keys()) {
    const changed = preimage.slice();
    changed[index] = index === 0 ? 304 : changed[index] + 1;
    assert.equal(checkSignature(digestBytes(hash, changed), signature), false);
  }
}

function compareSignerResult(hash, signed, fixture) {
  assert.equal(signed.error, undefined, 'official signing failed');
  assert.equal(signed.txType, fixture.type);
  assert.equal(signed.txHash, fixture.fixedDigest, 'official transaction digest mismatch');
  verifySignedInfo(hash, signed.txInfo, fixture);
  console.log('PASS chain=300 txType=' + fixture.type + ' txHash=' + fixture.fixedDigest + ' signature=verified');
}

const adapterUrl = new URL('../src/lighter-testnet-adapter.ts', import.meta.url);
const mathUrl = new URL('../src/paper-math.ts', import.meta.url);

async function verifyAdapter(hash) {
  // Node strips TypeScript natively. Resolve only the adapter's existing extensionless Bun import.
  const hook = registerHooks({ resolve(specifier, context, next) {
    return next(context.parentURL === adapterUrl.href && specifier === './paper-math' ? mathUrl.href : specifier, context);
  } });
  let module;
  try { module = await import(adapterUrl.href); }
  finally { hook.deregister(); }

  const requests = [];
  const adapter = new module.LighterTestnetAdapter({
    environment: 'testnet', sessionOptIn: true, chainId: 300, privateKey: '1'.padStart(64, '0'),
    keyIndex: 4, accountIndex: 77, signer: globalThis,
    request: async (url, init) => {
      // Snapshot the actual serialized form; never send it, and never echo a fixture digest as proof.
      requests.push({ url, method: init.method, headers: new Headers(init.headers), form: String(init.body) });
      return Response.json({ code: 200, tx_hash: 'offline-mock-' + requests.length });
    },
  });

  function checkForm(body, fixture) {
    assert.deepEqual([...body.keys()].sort(), ['tx_info', 'tx_type']);
    assert.equal(body.get('tx_type'), String(fixture.type));
    verifySignedInfo(hash, body.get('tx_info'), fixture);
  }

  function checkRequest(result, fixture, count) {
    assert.equal(requests.length, count, 'expected one request per operation');
    assert.deepEqual(result, { status: 'accepted', txHash: 'offline-mock-' + count });
    const { url, method, headers, form } = requests[count - 1];
    assert.equal(url, 'https://api.testnet.lighter.xyz/api/v1/sendTx');
    assert.equal(method, 'POST');
    assert.equal(headers.get('content-type'), 'application/x-www-form-urlencoded');
    checkForm(new URLSearchParams(form), fixture);
    console.log('PASS adapter->mock chain=300 txType=' + fixture.type + ' digest=' + fixture.fixedDigest +
      ' formFields=verified signature=verified');
  }

  // Explicit fixture precision exercises the normal decimal-to-integer adapter path.
  const create = await adapter.submitIoc({ market: { market_id: 4096, size_decimals: 5, price_decimals: 1 },
    clientOrderIndex: 12345, side: 'sell', quantity: '0.01250', worstPrice: '5000.7',
    orderType: 'limit', reduceOnly: true, nonce: 42 });
  checkRequest(create, btcCreate, 1);
  checkRequest(await adapter.cancelOrder(4096, 12345, 43), btcCancel, 2);

  // Exercise the verifier on copies of the emitted forms. No additional signing or requests.
  const original = new URLSearchParams(requests[0].form);
  const swapped = new URLSearchParams(original);
  swapped.set('tx_type', '15');
  assert.throws(() => checkForm(swapped, btcCreate), assert.AssertionError);
  const edited = new URLSearchParams(original);
  const info = JSON.parse(original.get('tx_info'));
  edited.set('tx_info', JSON.stringify({ ...info, Price: info.Price + 1 }));
  assert.throws(() => checkForm(edited, btcCreate), assert.AssertionError);
  const cancelInfo = JSON.parse(new URLSearchParams(requests[1].form).get('tx_info'));
  edited.set('tx_info', JSON.stringify({ ...info, Sig: cancelInfo.Sig }));
  assert.throws(() => checkForm(edited, btcCreate), /ECDSA signature mismatch/);
  console.log('PASS controls: swapped type, one-tick price edit and substituted signature rejected');
}

async function verify(directory, adapterMode) {
  assert(process.permission, 'requires a permission-restricted Node process');
  for (const scope of ['net', 'child', 'worker', 'addons', 'ffi', 'wasi', 'fs.write']) {
    assert.equal(process.permission.has(scope), false, scope + ' must be disabled');
  }
  const files = {};
  for (const [name, sha] of Object.entries(pins)) {
    const bytes = readFileSync(path.join(directory, name));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, name + ' SHA-256 mismatch');
    files[name] = bytes;
  }
  const hash = makeHash(files['lighter_poseidon.rs'].toString('utf8'));
  runInThisContext(files['wasm_exec.js'].toString('utf8'), { filename: 'wasm_exec.js' });
  // Freeze the Go wall clock, independently of its monotonic clock.
  const realDate = Date;
  globalThis.Date = class extends realDate {
    constructor(...args) { super(...(args.length ? args : [1700000000000])); }
    static now() { return 1700000000000; }
  };
  const go = new globalThis.Go();
  const { instance } = await WebAssembly.instantiate(files['lighter-signer.wasm'], go.importObject);
  void go.run(instance);
  if (adapterMode) {
    await verifyAdapter(hash);
    return;
  }
  assert.deepEqual(globalThis.CreateClient('', '1'.padStart(64, '0'), 300, 4, 77), {});
  compareSignerResult(hash, globalThis.SignCreateOrder(1, 12345, 1250, 50007, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 42, 4, 77), createFixture);
  compareSignerResult(hash, globalThis.SignCancelOrder(1, 12345, 0, 43, 4, 77), cancelFixture);
}

if (process.argv[2] === '--child') {
  await verify(process.argv[3], process.argv[4] === '--adapter');
} else {
  const [directoryArg, ...options] = process.argv.slice(2);
  assert(directoryArg && (options.length === 0 || (options.length === 1 && options[0] === '--adapter')),
    'usage: node scripts/verify-lighter-positional-vectors.mjs <artifact-directory> [--adapter]');
  const directory = path.resolve(directoryArg);
  const files = Object.keys(pins).map(name => path.join(directory, name));
  if (options.length) files.push(fileURLToPath(adapterUrl), fileURLToPath(mathUrl));
  const child = spawnSync(process.execPath, [
    '--permission', ...files.map(file => '--allow-fs-read=' + file),
    fileURLToPath(import.meta.url), '--child', directory, ...options,
  ], { env: { SystemRoot: process.env.SystemRoot }, timeout: 30000, stdio: ['ignore', 'inherit', 'inherit'] });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
}
