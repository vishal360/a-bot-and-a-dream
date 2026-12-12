# Operator session token

The terminal accepts state-changing requests only from a holder of the operator session token. This page describes what the token protects, how it reaches the browser and the local scripts, how the launcher stores it, and what it does not protect against.

## What it protects

- Every non-ingest `POST` to `/api/*` must carry the header `X-Algory-Operator: <token>`, in addition to the existing same-origin `Origin` and JSON content-type checks. Without it the server answers `401 Operator session token required` (`src/server.ts`, `src/operator-session.ts`).
- `/api/ingest/*` keeps its own bearer token and does not use the operator token.
- `GET` requests stay open and read-only. A browser without the token can watch the dashboard but cannot change anything.

## Lifecycle

- One token per server process. The server either takes `ALGORY_OPERATOR_TOKEN` from its environment or generates 32 random bytes at startup. It never persists or logs the token.
- The server deletes `ALGORY_OPERATOR_TOKEN` from its own `process.env` right after reading it, so child processes (Python workers, Bun workers) do not inherit it.
- The server stores only a sha256 digest and compares request digests with a constant-time comparison.
- A restart always means a new token. A browser tab or script holding the old token gets `401` until it receives the new one.

## Delivery paths

- **Launcher (`Dashboard.cmd`, `scripts/dashboard-control.ps1`) and the ABAD button (`scripts/start-terminal.ps1`).** On a cold start the launcher generates the token with the .NET `RandomNumberGenerator` (32 bytes, base64url, 43 characters), sets `ALGORY_OPERATOR_TOKEN` only around `Start-Process` and restores the previous value in a `finally` block, writes the encrypted token file (below), and opens the browser at `http://127.0.0.1:<port>/#operator=<token>`. No manual copying is needed.
- **Manual `bun start`.** The banner prints a one-time fragment URL only when stdout is an interactive terminal (`process.stdout.isTTY`). Under systemd, Docker, a pipe or a redirected log file it prints a tokenless line saying stdout is not a terminal and telling the operator to use the launcher or set `ALGORY_OPERATOR_TOKEN`. No log ever holds the token. When a token is supplied through the environment, the banner says only `Operator session: launcher-supplied token in use`.
- **Scripted starts.** Set `ALGORY_OPERATOR_TOKEN` yourself. It must be at least 32 random bytes: base64url with 43 or more characters, or hex with 64 or more characters. Weaker values are refused at startup.

## Browser storage

`src/web/operator-session.ts` reads `#operator=` on page load, stores the value in `sessionStorage` under `algory.operator`, and strips the fragment from the address bar with `history.replaceState`. `sessionStorage` is scoped to the exact origin (host and port) and to the tab, so closing the tab forgets the token. Every `POST` from the UI adds the header. Use the launcher's Open action to get a new authorized tab.

## Launcher storage (encrypted file)

Per the operator decision recorded after plan check, the token is never stored in plain text. The launcher keeps it in `data/dashboard-launcher/operator-token-<port>.json` (git-ignored):

- The file is created empty, and its ACL is set before any content is written: inheritance is removed and the only access rule is FullControl for the current Windows user.
- The token is encrypted with `ConvertFrom-SecureString` without a key, which uses DPAPI in CurrentUser scope. Only the same Windows user on the same machine can decrypt it.
- The record also holds the server's `processId`, its process start time and the port. `owner.json` never contains the token.
- Stop deletes the file together with `owner.json`.

Helper functions live in `scripts/operator-token.ps1` (`New-OperatorToken`, `Save-OperatorToken`, `Read-OperatorToken`, `Remove-OperatorToken`).

## Reuse rules

`Read-OperatorToken` returns the token only when the recorded process is alive, its start time matches, and that same process is listening on the port. In every other case it returns nothing, and the caller does not invent a token:

- **Warm Start and Open** reuse the stored token for the running server. If none is available, they open the plain URL and say the browser is read-only until the dashboard is stopped and started from the launcher.
- **ABAD button** reuses the stored token when port 3000 is already running. If the server was started some other way, it opens nothing and asks the operator to stop it and press the button again.
- **No launcher ever opens a fresh token the running server does not know.**

## Helper scripts

`scripts/enable-shadow.ps1` resolves the token from `ALGORY_OPERATOR_TOKEN` first, then from the launcher's encrypted file for port 3000. `scripts/set-telegram.ps1 -Test` restarts the terminal through the ABAD start script before it posts, so it reads the encrypted file first and falls back to `ALGORY_OPERATOR_TOKEN`. Both send `X-Algory-Operator`, and both stop with `No operator session. Start the dashboard with the launcher first.` when no token is found.

## What it does not protect against

- Any process running as the same Windows user can call DPAPI to decrypt the token file, read the server's memory, or read the browser's command line when the launcher opens the fragment URL. DPAPI and the ACL do not separate programs that run under one user account.
- Full isolation from same-user malware needs the server to run as a separate OS user. The roadmap plans that later.

The token does stop tokenless local scripts, other OS users on the machine, cross-origin web pages, and browser extensions that never see the fragment URL.

## Bootstrap fallback

If the operator's desktop check (plan 01-05, Task 3) shows that the browser drops the `#operator=` fragment when the launcher opens it, plan 01-15 adds a one-time `?bootstrap=` exchange in this phase and documents it here. If the fragment survives, plan 01-15 marks this fallback as not needed.
