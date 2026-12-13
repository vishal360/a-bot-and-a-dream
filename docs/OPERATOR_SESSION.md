# Operator session token

A local dashboard tab can stop paper automation even if its operator session has expired. It cannot restart it.

## What it protects

- Dashboard POSTs require an allowed loopback Host, matching Origin and `application/json`. A mismatch returns 403 even with a valid session.
- Protected actions require `X-Algory-Operator: <token>` or return 401. This includes reset, enable, resume, starting a bot, orders, cancellation, risk changes and minting bootstrap codes. New routes are protected by default.
- `/api/operator/bootstrap` requires a valid single-use code. `/api/ingest/*` retains its own bearer authentication. `GET` requests remain read-only.

## Kill controls without a session

- Without a session, `/api/halt` blocks new paper exposure, `/api/fleet/pause` pauses one bot, `/api/fleet/disable` and `/api/agents/disable` withdraw automation, and `/api/agents/lock` revokes promotion. `/api/command` accepts only a bounded, explicit `pause` without a session. The server dispatches that fixed action, never an arbitrary command.
- **Halt leaves positions open.** Use halt to block new exposure. Pausing a Fleet bot or disabling Fleet also stops its strategy-driven exits, so monitor any open positions separately. The legacy `/api/paper/flatten` is disabled. Phase 6 must verify reduce-only flattening before it becomes an emergency control. No external broker is controlled here.

A local program can forge browser headers and repeatedly pause or halt automation. The operator accepted that availability trade-off on 2026-12-13. Audit records show the action, not proof of who performed an unsigned halt. Keep the control plane bound to loopback.

## Lifecycle

- The server accepts `ALGORY_OPERATOR_TOKEN_SHA256` or generates a fresh token from 32 random bytes when no digest is supplied. It compares the SHA-256 digest of `X-Algory-Operator` with the stored digest in constant time. The digest itself cannot authenticate. A digest cannot prove the strength of its input at startup. Verification therefore rejects weak headers even when the hash matches. Use at least 32 random bytes encoded as base64url or hex.
- Never put the plaintext in the server environment. The server refuses `ALGORY_OPERATOR_TOKEN` at startup, even when the digest is present. On Bun 1.4.4 for Windows (probed 2026-12-13), default child processes and Workers inherit the startup environment snapshot even after `process.env` changes. A default child of a Worker can inherit that snapshot even when the Worker received a filtered environment.
- The workbench passes an explicit allowlist. The separate rclone CLI path also filters both operator keys explicitly. The engine-hashed Worker in `src/research-jobs.ts` uses the default environment and can inherit the digest. The pinned Python spawn in `src/btc-statistics-worker.ts` also uses the default environment, though the server has no current runtime import path to it. Both sites rely on keeping plaintext out of the launching environment.
- The launcher and manual generation rotate the token at restart. Scripted launches must supply a fresh digest each time. Clients holding an old token get `401` after rotation.

## Delivery paths

- **Launcher (`Dashboard.cmd`, `scripts/dashboard-control.ps1`) and the ABAD button (`scripts/start-terminal.ps1`).** On a cold start the launcher generates the token with the .NET `RandomNumberGenerator` (32 bytes, base64url, 43 characters), passes only `ALGORY_OPERATOR_TOKEN_SHA256` to the server and excludes the plaintext key, writes the encrypted token file (below), mints a one-time bootstrap code with the token, and opens the browser at `http://127.0.0.1:<port>/?bootstrap=<code>` (see Bootstrap fallback). The token itself never goes into a URL. No manual copying is needed.
- **Manual `bun start`.** The banner prints a one-time fragment URL only when stdout is an interactive terminal (`process.stdout.isTTY`). Under systemd, Docker, a pipe or a redirected log file it prints a tokenless line saying stdout is not a terminal and telling the operator to use the launcher or set `ALGORY_OPERATOR_TOKEN_SHA256`. No log ever holds the token. When a digest is supplied through the environment, the banner says only `Operator session: launcher-supplied token in use`.
- **Scripted starts.** Generate at least 32 cryptographically random bytes, as the launcher and tests do. Encode them as base64url or hex. Hash the UTF-8 bytes of that exact token string and pass the lowercase hex digest in `ALGORY_OPERATOR_TOKEN_SHA256`. Keep the original string for client requests. The server requires 64 lowercase hex characters with at least ten distinct characters. It cannot measure the strength of the original token from the digest.

## Browser storage

`src/web/operator-session.ts` reads `#operator=` (manual `bun start` banner URL) or exchanges a `?bootstrap=` code (launchers) on page load, stores the resulting token in `sessionStorage` under `algory.operator`, and strips the fragment or query parameter from the address bar with `history.replaceState`. `sessionStorage` is scoped to the exact origin (host and port) and to the tab, so closing the tab forgets the token. Every `POST` from the UI adds the header. Use the launcher's Open action to get a new authorized tab.

## Launcher storage (encrypted file)

Per the operator decision recorded after plan check, the token is never stored in plain text. The launcher keeps it in `data/dashboard-launcher/operator-token-<port>.json` (git-ignored):

- The file is created empty, and its ACL is set before any content is written: inheritance is removed and the only access rule is FullControl for the current Windows user.
- The token is encrypted with `ConvertFrom-SecureString` without a key, which uses DPAPI in CurrentUser scope. Only the same Windows user on the same machine can decrypt it.
- The record also holds the server's `processId`, its process start time and the port. `owner.json` never contains the token.
- Stop deletes the file together with `owner.json`.

Helper functions live in `scripts/operator-token.ps1` (`New-OperatorToken`, `Save-OperatorToken`, `Read-OperatorToken`, `Get-BootstrapUrl`, `Remove-OperatorToken`).

## Reuse rules

`Read-OperatorToken` returns the token only when the recorded process is alive, its start time matches, and that same process is listening on the port. In every other case it returns nothing, and the caller does not invent a token:

- **Warm Start and Open** reuse the stored token for the running server to mint a fresh bootstrap code. If no token is available, or the server issues no code, they open the plain URL for viewing and emergency controls until the dashboard is stopped and started from the launcher.
- **ABAD button** reuses the stored token when port 3000 is already running. If the server was started some other way, it opens nothing and asks the operator to stop it and press the button again.
- **No launcher ever opens a fresh token the running server does not know.**

## Helper scripts

`scripts/enable-shadow.ps1` resolves the token from `ALGORY_OPERATOR_TOKEN` first, then from the launcher's encrypted file for port 3000. `scripts/set-telegram.ps1 -Test` restarts the terminal through the ABAD start script before it posts, so it reads the encrypted file first and falls back to `ALGORY_OPERATOR_TOKEN`. These plaintext values are for HTTP clients only. Exclude them from every server launch. Both send `X-Algory-Operator`, and both stop with `No operator session. Start the dashboard with the launcher first.` when no token is found.

## What it does not protect against

- Any process running as the same Windows user can call DPAPI to decrypt the token file, read the server's memory, or mint its own bootstrap codes with that token. The browser's command line briefly shows the one-time bootstrap code, which is single-use and expires after 60 seconds. DPAPI and the ACL do not separate programs that run under one user account.
- Full isolation from same-user malware needs the server to run as a separate OS user. The roadmap plans that later.

The token does stop tokenless local scripts, other OS users on the machine, cross-origin web pages, and browser extensions that never see the fragment URL.

## Bootstrap fallback

Implemented in plan 01-15.

**Why.** On 2026-12-13 the operator's desktop check for plan 01-05 recorded `A3: failed`: the default browser (Brave, opened by `Start-Process` through Windows ShellExecute) loaded the page without the `#operator=` fragment, so the launcher opened a read-only session. A query string reaches the page where the fragment did not, but a query string is sent to the server and kept in browser history, so it must never carry the operator token.

**Flow.**

1. The launcher (`Get-BootstrapUrl` in `scripts/operator-token.ps1`) sends `POST /api/operator/bootstrap-code` with `X-Algory-Operator: <token>`, the same-origin `Origin` header and a JSON body. This route sits behind the normal operator-token guard, so only a caller holding the token can mint a code.
2. The server returns `{ code }`: 32 random bytes in base64url. It keeps only the code's sha256 digest and its mint time. Minting again replaces the outstanding code, so at most one exists.
3. The launcher opens `http://127.0.0.1:<port>/?bootstrap=<code>`.
4. Before the first render, `redeemBootstrapCode()` in `src/web/operator-session.ts` removes `bootstrap` from the address bar with `history.replaceState`, then posts `{ code }` as same-origin JSON to `/api/operator/bootstrap`. The parameter is gone from the address bar even if the request fails.
5. If the code matches and is less than 60 seconds old, the server consumes it and returns a new browser token. The page stores that token in `sessionStorage`. Any other request gets `401 Bootstrap code invalid or expired`.

**Rules on the server** (`src/operator-session.ts`, `src/server.ts`):

- `/api/operator/bootstrap` accepts a one-time code instead of the operator header. It runs after the `Origin` and JSON content-type check, so a cross-origin page still gets `403`. Its body is capped at 4 KiB.
- A code works once and expires 60 seconds after minting. A code never passes the operator-token check by itself.
- The server keeps at most 8 redeemed browser-token digests. Redeeming a ninth drops the oldest, and that tab gets `401` until the launcher's Open action gives it a new code.
- The server never prints, logs or persists a code or a browser token. The startup banner is unchanged: the `#operator=` URL is printed only to an interactive terminal (plan 01-03), and a launcher start prints `Operator session: launcher-supplied token in use`.

**Limits.**

- A code left in browser history or on the browser's command line is already spent or expired. Opening that history entry again permits viewing and emergency stops, not reset or other protected actions.
- A process running as the same Windows user that can read the launcher's token can mint codes. This is the same residual risk as the token itself (see above).
- The manual `bun start` path still uses the `#operator=` banner URL. If your browser drops the fragment, start the dashboard with the launcher instead.
