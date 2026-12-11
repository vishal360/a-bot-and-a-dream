# Stage 4: isolated, opt-in Lighter testnet adapter

## Status and scope

This is an independent transport building block, **not an enabled trading integration**. Nothing imports it into the server or registers a route. Importing the module has no signer, filesystem, environment-variable, or network side effects. Construction requires explicit `sessionOptIn: true`, `environment: 'testnet'`, and `chainId: 300` and initializes only an injected signer. Every isolated adapter HTTP request is pinned to `https://api.testnet.lighter.xyz`; URL overrides and mainnet configuration are rejected.

**The adapter bundles no signer.** A separate offline verifier exercised the official positional WASM on two expired chain-300 fixtures and independently checked their transaction digests and signatures (see ID75 below). The adapter unit tests still use a fake signer and fake fetch. No venue request, registration, order submission or testnet execution was part of this verification.

## Official contract used

References:

- [Official TypeScript/WASM quickstart](https://docs.lighter.xyz/developers/getting-started/quickstart-typescript.md)
- [Official transaction signing guide](https://docs.lighter.xyz/developers/integration-guides/signing-transactions.md)

The injected `LighterTestnetWasm` interface mirrors the documented positional exports:

```text
CreateClient('', privateKey, 300, keyIndex, accountIndex)
SignCreateOrder(marketId, clientOrderIndex, baseSizeInt, priceInt,
  isAsk, orderType, timeInForce, reduceOnly, triggerPrice, orderExpiry,
  integratorAccount, integratorTakerFee, integratorMakerFee,
  selfTradeBehavior, selfTradeEquality, skipNonce, nonce, keyIndex, accountIndex)
SignCancelOrder(marketId, orderIndex, 0, nonce, keyIndex, accountIndex)
```

`CreateClient` is called with an **empty URL**, never an HTTP origin. No `CheckClient`, implicit nonce `-1`, or other signer-side HTTP operation is exposed. The caller must inject the actual official exports after independently verifying and loading their matching WASM/glue build. The interface does not implement cryptography itself.

## Order boundary

`submitIoc` supports only explicit market or limit **IOC** orders. It always signs `timeInForce=0`, `orderExpiry=0`, `triggerPrice=0`, zero integrator fields, zero self-trade fields, and `skipNonce=0`. Runtime attempts to override lifecycle fields are rejected. A required positive `worstPrice` bounds execution: buys pay no more and sells receive no less than that limit, according to venue IOC semantics. An explicit boolean `reduceOnly` is mandatory and transmitted as `0`/`1`; it is not inferred from local position guesses. This adapter does not independently validate a position or guarantee venue enforcement.

Quantity and worst price must be unsigned ordinary decimal **strings**. They pass through the existing exact `units` conversion using validated `size_decimals` and `price_decimals`, each an integer from 0 through 8. There is no `Math.round`, implicit float quantity, exponent-string conversion, precision truncation, or unsafe integer conversion. Positive integer results must fit JavaScript's safe integer range before crossing the documented WASM number interface. Client order IDs must fit uint48; uniqueness across markets is the coordinator's responsibility. Cancel order IDs must be nonnegative safe integers. Create and cancel nonces must be integers from zero through `2^48 - 1`, inclusive.

The optional `readMarketMetadata(marketId)` read uses the fixed `/api/v1/orderBookDetails` endpoint and validates one unique matching market and its actual signing decimals. It deliberately does **not** substitute `supported_size_decimals` / `supported_price_decimals`, which can describe display precision. Alternatively the coordinator may inject already-validated explicit signing metadata; its provenance/freshness remains the coordinator's responsibility.

### December 9 public testnet metadata readback

At 19:01 IST, the [official Lighter API reference](https://docs.lighter.xyz/api/readme.md) listed `https://api.testnet.lighter.xyz` for Lighter testnet (chain 300). The adapter's previous origin, `testnet.zklighter.elliot.ai`, failed DNS lookup (curl exit 6; no HTTP response or body pin). These observations concern Lighter testnet, not the separate Robinhood Chain testnet or the mainnet strategy market.

| Public GET on the documented host | Retained body | Exact-byte SHA-256 |
| --- | --- | --- |
| `/api/v1/orderBookDetails` | [HTTP 200, 7,066 bytes](../data/lighter-testnet-orderbookdetails-20261209T133101Z/response.body): three perpetuals and two spot books. The only BTC perpetual was active, ID **4096**. | `8b090afd1105a7eadfa9e9dbe58e0325bd8ece6bf3c9d1e7da23c65c4c1c1235` |
| `/api/v1/orderBookDetails?market_id=1&filter=perp` | [HTTP 400, 47 bytes](../data/lighter-testnet-orderbookdetails-market1-20261209T133128Z/response.body): code **21602**, `invalid market index`. | `aaa2703afd2b70318f08847ddb8dfe2b484049e23d94b1ebac86c4a7b7bfc3ee` |

BTC 4096 reported `size_decimals=5` and `price_decimals=1`. The supported order precisions happened to be 5/1 as well. The [signing guide](https://docs.lighter.xyz/developers/integration-guides/signing-transactions.md) uses the unprefixed fields for integer encoding; the [order book reference](https://docs.lighter.xyz/api/orders/orderbooks.md) describes the supported fields as allowed order precision. The observed equality alone cannot establish which fields the adapter uses.

Run `bun scripts/check-lighter-testnet-btc-metadata.ts` to verify the retained bytes and exercise the actual metadata reader with a mock GET. It rejects ID 1 and returns 5/1 for 4096. On fixture copies, changing the supported pair leaves the result unchanged, and omitting either explicit encoding field makes the lookup fail. The isolated adapter now pins the documented host and requires an active BTC perpetual at ID 4096 with signing scales 5/1. A changed BTC symbol, product, status, ID or scale fails metadata validation. The coordinator bridge also checks its injected BTC binding. Direct IOC and cancel calls refuse ID 1 before signing, and direct IOC calls refuse other scales for 4096. The mainnet research target remains ID 1. Verification used the retained public bytes and local mocks; no account or venue transport was used.

## Nonces, transport, and result semantics

`nextNonce()` reads only the fixed `/api/v1/nextNonce?account_index=...&api_key_index=...` endpoint and requires a successful venue envelope plus a numeric or decimal-string nonce in the same inclusive 48-bit range. The [chain-300 coordinator](EXECUTION_COORDINATOR.md#lighter-chain-300-nonce-decisions) uses the reported value directly and refuses a nonce that overlaps a durable claim. There is no automatic nonce fetch, increment, or retry during a write. The coordinator supplies every nonce and must serialize all users of the key, reconcile unresolved outcomes, and ensure durable idempotency. One adapter instance rejects overlapping writes, but cannot coordinate separate instances, processes, or other clients of the same signer/key. Official WASM client state is owned by the injected runtime; avoid reinitializing that shared state for the same account/key underneath an adapter.

`submitIoc(order, assertCurrentLease?)` and `cancelOrder(marketId, orderIndex, nonce, assertCurrentLease?)` accept a synchronous **per-dispatch** lease fence. The coordinator must supply its current request's bound `assertCurrentLease` callback on integrated sends. It runs immediately before signing and again immediately before calling fetch for `sendTx`, with no intervening await. A pre-sign fence failure throws the generic signing error without signing or dispatching. If signing advances time or otherwise revokes the lease, the second fence prevents dispatch and returns generic `unknown`, never `rejected`; fence exception text is not exposed. The optional callback exists only for standalone opt-in testnet usage, not as a replacement for coordinator lease enforcement. No callback can revoke a transaction already passed to fetch.

The adapter checks the signer's numeric transaction type before dispatch: L2 create must be 14 and L2 cancel must be 15. Previously a swapped type reached the injected transport. An isolated regression now verifies both swaps raise a local signing error with zero HTTP calls. This checks the operation label; it does not authenticate venue acceptance or reconcile the order.

Writes are form-encoded `POST /api/v1/sendTx` with `tx_type` and `tx_info`. Redirects are errors, credentials are omitted, and referrers are suppressed. Timeout defaults to 10 seconds and must be within 100–30,000 ms; an abort signal and deadline race bound waiting even if the injected fetch ignores cancellation. Response bodies are read as a bounded stream: accumulated chunks may total at most 2 MiB before concatenation/UTF-8 decoding/JSON parsing. Oversized or timed-out streams are canceled; no unbounded `.text()` allocation is used. The fetch implementation still controls the size of any individual chunk it allocates.

Results are deliberately narrow:

- `accepted` requires HTTP success, numeric venue `code: 200`, and a nonempty bounded transaction hash; it returns `txHash` only. **Accepted does not mean sequenced, executed, filled, confirmed, or reconciled.**
- `rejected` requires an HTTP-successful parsed response with an explicit numeric non-200 venue code; only a generic reason is returned.
- `unknown` covers transport failures, timeout, HTTP failure, malformed responses, or missing transaction identity. A submission might already have reached the sequencer. **Do not automatically retry or reuse its nonce.** Reconcile externally before further action.

Validation and signer failures throw fixed local errors before any HTTP submission. Signer exception messages, venue messages, private keys, and signed payloads are never logged or attached as error causes. A raw key is passed once to injected `CreateClient` and is not retained by the adapter as a field. The caller and official WASM runtime still own their credential memory: this is not secure memory erasure, a vault, or protection against a malicious injected signer/fetch.

## Deliberate exclusions and integration obligations

There is no default signer, key file, environment-key loader, bundled binary, server route, automatic import into runtime, mainnet transport, automatic retry, auth-token handling, authenticated order/account lookup, guessed account snapshot schema, or account reconciliation/confirmation state. There is no native-stop method in this stage; do not route stops through IOC or claim protective-stop coverage. No transaction lookup method or execution-confirmation shortcut is provided.

The parent coordinator can integrate this independent interface later, behind its own explicit session authorization, risk gates, durable intent/nonce/transaction identities, cancellation policy, and authoritative account/order/transaction reconciliation. Authenticated reads must not be added without the official `CreateAuthToken` contract and validators. Actual execution confirmation needs a separately verified official event/read contract; `sendTx` acceptance alone is never sufficient.

## Local checks

With Bun on `PATH`:

```powershell
bun test tests/lighter-testnet-adapter.test.ts
bun run typecheck
```

The tests exercise official positional arguments, offline initialization, fixed testnet URL, opt-in rejection, IOC expiry zero, reduce-only mapping, exact decimal precision/overflow rejection, safe nonce reads, metadata validation, generic failures, missing hashes, bounded timeout, no retry, and overlapping-write refusal. They do not use actual keys or external HTTP.

## ID75: offline official signer evidence

**Earlier result: ECDSA public-key derivation only.** On Windows x64 with Node 26.13.1, [the address check](../scripts/verify-lighter-signer-address.mjs) initialized the official web WASM with public fixture scalar 1, chain 300, account index 77, key index 4, nonce 42 and a fixed past expiry. It took the compressed public key returned by WASM, decompressed it using Node's secp256k1 implementation, and independently applied Lighter's [address derivation](https://github.com/elliottech/lighter-go/blob/b1223ce99731ece71137cfaa21c210a8f38e31f0/signer/ecdsa_key_manager.go). The resulting 20 bytes matched the literal in Lighter's [published scalar-1 test](https://github.com/elliottech/lighter-go/blob/b1223ce99731ece71137cfaa21c210a8f38e31f0/signer/ecdsa_key_manager_test.go): `c7cddbf948d1f78144306ac73f197482fe035c2a`. This address is independent of chain, account and nonce. The check does not validate a signature, registration, transaction digest, or the adapter.

### Pins and reproduction

The [v1.0.16 manifest](https://github.com/elliottech/lighter-go/blob/b1223ce99731ece71137cfaa21c210a8f38e31f0/web-wasm/main.manifest.json) at release commit `b1223ce99731ece71137cfaa21c210a8f38e31f0` records build source commit `eb6db2175f28767a900229ef40a05ee406d83542` and Go 1.26.8. These are publisher provenance claims; the binary was hash-checked, not rebuilt.

| Local filename | Upstream artifact | Verified SHA-256 |
| --- | --- | --- |
| `main.wasm` | [Manifest's binary](https://github.com/elliottech/lighter-go/blob/b1223ce99731ece71137cfaa21c210a8f38e31f0/web-wasm/main.wasm) | `a079dffac5af1752e301f62a369c62a2bb76c5afe10205277fb8b3fdb6977c64` |
| `wasm_exec.js` | [Go runtime](https://github.com/golang/go/blob/go1.26.8/lib/wasm/wasm_exec.js) | `0c949f4996f9a89698e4b5c586de32249c3b69b7baadb64d220073cc04acba14` |

Place the two raw files in a local directory. From the repository root, run:

```powershell
node scripts/verify-lighter-signer-address.mjs C:\path\to\artifacts
bun test ./tests/lighter-testnet-adapter.test.ts
```

The verifier has no download step. It launches a separate Node process with a minimal environment, no stdin, a 30-second timeout, and Node permissions restricting file reads and denying network access, writes, subprocesses and native addons. It hashes both inputs before executing the runtime. In separate negative runs, modifying the glue and modifying the WASM each produced a SHA-256 mismatch and exit 1 before WASM startup. The focused adapter run passed 14 tests with 103 assertions (Bun 1.4.4); those tests still use an injected fake signer.

### Chain-300 create and cancel: positional v1.0.16 verified offline

The [vector verifier](../scripts/verify-lighter-positional-vectors.mjs) passed with the official **positional** signer at the v1.0.16 release commit. It calls the same synchronous 5/19/6-argument exports as the adapter, with an empty client URL and public secp256k1 scalar 1. It checks the complete unsigned field echo, the returned numeric transaction type, the 40-byte transaction hash, and the 64-byte low-s ECDSA signature. These are **locally derived, reproducible vectors**, not publisher-issued transaction examples.

| Chain-300 fixture | Nonce | Expected transaction hash (hex, five little-endian u64s) |
| --- | ---: | --- |
| L2 create order, type **14**, limit sell IOC, reduce-only | 42 | `8a3bb5265e25338b6fbc7abf4a19ed856a57a3e527d4eab5ca4a15bc25fb3cb7e8019300d52e9afe` |
| L2 cancel order, type **15**, by client order index | 43 | `9c5e53c3c1bf87e704b47c4771cfd9b7b8471a975c63c89168591a2c6cb7a3985cbcee09de68856d` |

Both fixtures use account 77, API key index 4, market 1 and client order index 12345. Create signs integer base amount 1250 and price 50007, with trigger price and **order expiry** zero. Both have skip-nonce zero and no transaction attributes. **Transaction expiry** is separate: the [Go client](https://github.com/elliottech/lighter-go/blob/b1223ce99731ece71137cfaa21c210a8f38e31f0/client/tx_client.go) sets it to wall time + 599 seconds. The child clock is fixed at 1700000000000 ms, so both sign `ExpiredAt=1700000599000`. No signing randomness or venue metadata is supplied by the oracle.

**Independent expected result.** The [Rust prover's create](https://github.com/elliottech/lighter-prover/blob/f323a76b95004f6aa41b2a28af525036393c3537/circuit/src/transactions/l2_create_order.rs) and [cancel](https://github.com/elliottech/lighter-prover/blob/f323a76b95004f6aa41b2a28af525036393c3537/circuit/src/transactions/l2_cancel_order.rs) hash methods specify the ordered fields; the [prover constants](https://github.com/elliottech/lighter-prover/blob/f323a76b95004f6aa41b2a28af525036393c3537/circuit/src/types/constants.rs) distinguish L2 create/cancel (14/15) from L1 create (7) and L2 cancel-all (16). Chain 300 is a separate input, not a transaction type. The verifier builds those preimages from fixture literals, never from signer output. Its BigInt implementation uses the prover's width-12, rate-8 Poseidon2 sponge, [matrix](https://github.com/elliottech/lighter-prover/blob/f323a76b95004f6aa41b2a28af525036393c3537/p3/crates/p3-schnorr/src/poseidon.rs) and pinned round constants. Empty [transaction attributes](https://github.com/elliottech/lighter-go/blob/b1223ce99731ece71137cfaa21c210a8f38e31f0/types/txtypes/tx_attributes.go) leave the hash unchanged. Per the [prover's ECDSA message format](https://github.com/elliottech/lighter-prover/blob/f323a76b95004f6aa41b2a28af525036393c3537/p3/crates/p3-ecdsa/src/types.rs), Node verifies raw `r || s` against the known generator public key over Keccak-256 of the personal-sign prefix plus the **40 raw digest bytes**. Changing each preimage field separately (including 300 to 304) invalidated the original signature for both fixtures.

**Which artifact.** The [v1.0.16 release](https://github.com/elliottech/lighter-go/releases/tag/v1.0.16) lists the **web** WASM, whose deferred, underscored functions have a different ABI. The [v1.0.16 CI run](https://github.com/elliottech/lighter-go/actions/runs/48155183626) at `b1223ce99731ece71137cfaa21c210a8f38e31f0` also produced the separate [positional target](https://github.com/elliottech/lighter-go/blob/b1223ce99731ece71137cfaa21c210a8f38e31f0/wasm/main.go). Its [workflow](https://github.com/elliottech/lighter-go/blob/b1223ce99731ece71137cfaa21c210a8f38e31f0/.github/workflows/ci.yml) pairs that build with Go 1.26.8 glue. The older [v1.0.9 release](https://github.com/elliottech/lighter-go/releases/tag/v1.0.9) did publish a positional WASM directly; its [40-byte Schnorr key manager](https://github.com/elliottech/lighter-go/blob/8854554703385766c73410b43e93075447f36a4c/signer/key_manager.go) is not the ECDSA signer tested here.

**Reproduce.** The official [artifact metadata](https://api.github.com/repos/elliottech/lighter-go/actions/artifacts/16213375497) gives archive SHA-256 `3e77d42ce81840e84f8255707b6328c1eb5badaadbdc7ffe8d1e76b0693e5509` and expiry 2027-03-08. The GitHub archive endpoint returned HTTP 401 anonymously; the [public download mirror](https://nightly.link/elliottech/lighter-go/actions/runs/48155183626/lighter-go-linux-windows-wasm.zip) supplied bytes matching GitHub's digest. Verify the archive before extracting **only** the two files below. If the archive expires, the release [build-wasm recipe](https://github.com/elliottech/lighter-go/blob/b1223ce99731ece71137cfaa21c210a8f38e31f0/justfile) specifies the positional source and build flags; the verifier requires the same bytes. No local rebuild is claimed.

| File to place in one directory | SHA-256 checked before execution |
| --- | --- |
| `lighter-signer.wasm` (positional, from the CI archive) | `5bae8422b24b3a1f164b4a38cb3235d982fb7086840a7a88824079dab151c15c` |
| `wasm_exec.js` (archive; [Go 1.26.8 source](https://raw.githubusercontent.com/golang/go/go1.26.8/lib/wasm/wasm_exec.js)) | `0c949f4996f9a89698e4b5c586de32249c3b69b7baadb64d220073cc04acba14` |
| [`lighter_poseidon.rs` (raw prover source, read as data)](https://raw.githubusercontent.com/elliottech/lighter-prover/f323a76b95004f6aa41b2a28af525036393c3537/p3/crates/p3-schnorr/src/lighter_poseidon.rs) | `001169b18e33e074a315e096c658dfb2e28ed7307f1ae378ce7447fb15d06924` |

From the repository root, tested with Node 26.13.1 on Windows x64:

```powershell
node scripts/verify-lighter-positional-vectors.mjs C:\path\to\positional-artifacts
```

The default command calls the signer directly. Both modes verify the three artifact pins before executing the WASM, sign only the expired fixtures and run in a network-denied child.

#### Verify the forms emitted by the adapter

```powershell
node scripts/verify-lighter-positional-vectors.mjs C:\path\to\positional-artifacts --adapter
```

This mode runs the checkout's `LighterTestnetAdapter.submitIoc` and `cancelOrder` with the official positional WASM and an in-memory mock transport. The check captured exactly two form-encoded POSTs intended for the fixed testnet `sendTx` URL. With fixture size/price decimals 5/1, a reduce-only limit IOC sell of `0.01250` at `5000.7` produced base amount 1250 and price 50007. The create (type 14, nonce 42) and cancel (type 15, nonce 43) both used client order index 12345. The earlier ID-1 signer vectors above remain reproducible in direct mode. Adapter mode now uses the same expired fixtures with MarketIndex 4096. All decoded fields matched, and the signatures from the **serialized forms** verified against the independently derived create digest `e2eb83f861f8249f822f6e8c5b9bec8fe47780bb9b48d922f4eac2ca7bb86bcb907b9f83537892fb` and cancel digest `5e95b7592bfc8ca5c9dd40f67abcc1a6fe983c6a188ae5226668c7bc4c1f1a0453b19a8a3d64b60c`. The mock returned synthetic receipt IDs, not those digests. Changing the outer type, changing the price by one tick, or substituting the cancel signature into the create form failed verification.

**Remaining ID75 evidence:** neither mode exercises an adapter-to-venue round trip. A supplied integer size/price does not establish authoritative market decimals; signing two explicit nonces does not show when the venue consumes or rejects them. Registration, authenticated order/fill/position readback and reconciliation, and the coordinator's session/evidence substitution checks remain separate gates. No venue account was accessed.
