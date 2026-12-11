import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, ECDH } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';

// lighter-go v1.0.16 web-wasm/main.manifest.json; check the exact bytes before execution.
const wasmSha = 'a079dffac5af1752e301f62a369c62a2bb76c5afe10205277fb8b3fdb6977c64';
const glueSha = '0c949f4996f9a89698e4b5c586de32249c3b69b7baadb64d220073cc04acba14';
const expectedAddress = 'c7cddbf948d1f78144306ac73f197482fe035c2a';

function checkedBytes(file, expectedSha) {
  const bytes = readFileSync(file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedSha, path.basename(file) + ' SHA-256 mismatch');
  return bytes;
}

async function verify(wasmPath, gluePath) {
  assert(process.permission, 'restricted child required');
  for (const scope of ['net', 'child', 'worker', 'addons', 'ffi', 'wasi', 'fs.write']) {
    assert.equal(process.permission.has(scope), false, scope + ' must be disabled');
  }
  const wasm = checkedBytes(wasmPath, wasmSha);
  const glue = checkedBytes(gluePath, glueSha);
  runInThisContext(glue.toString('utf8'), { filename: 'wasm_exec.js' });
  const go = new globalThis.Go();
  const { instance } = await WebAssembly.instantiate(wasm, go.importObject);
  void go.run(instance);

  // Public scalar 1 from signer/ecdsa_key_manager_test.go. Fixed, expired fixture;
  // no URL, wallet signature, signer credentials or submission facility.
  const result = await globalThis._createECDSAClientByPrv('1'.padStart(64, '0'), 300, 77, 42, 1700000000000, 4, false)();
  assert.equal(result.success, true, 'fixture initialization failed');
  assert.match(result.pk, /^(02|03)[0-9a-f]{64}$/);
  const point = ECDH.convertKey(Buffer.from(result.pk, 'hex'), 'secp256k1', undefined, undefined, 'uncompressed');
  const digest = createHash('keccak-256').update('LIGHTER_L2_ECDSA_V1').update(point.subarray(1)).digest('hex');
  assert.equal(digest.slice(-40), expectedAddress, 'official ECDSA address vector mismatch');
  console.log('PASS: official scalar-1 ECDSA address vector ' + expectedAddress);
}

if (process.argv[2] === '--child') {
  await verify(process.argv[3], process.argv[4]);
} else {
  assert.equal(process.argv.length, 3, 'usage: node scripts/verify-lighter-signer-address.mjs <artifact-directory>');
  const script = fileURLToPath(import.meta.url);
  const wasm = path.resolve(process.argv[2], 'main.wasm');
  const glue = path.resolve(process.argv[2], 'wasm_exec.js');
  const child = spawnSync(process.execPath, [
    '--permission', '--allow-fs-read=' + wasm, '--allow-fs-read=' + glue, script, '--child', wasm, glue,
  ], {
    env: { SystemRoot: process.env.SystemRoot }, timeout: 30000, stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
}
