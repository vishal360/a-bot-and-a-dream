# Clickable Windows dashboard control

Double-click `Dashboard.cmd`, or use the **A Bot and a Dream Dashboard** desktop shortcut. The control panel has **Start Dashboard**, **Open Dashboard**, and **Stop Dashboard** buttons. Closing the panel leaves the server running; Stop explicitly stops it. Starting opens your default browser when ready.

Default URL: **http://127.0.0.1:3001**. Port 3001 is used by the current ALGORY checkout. The launcher starts this checkout's dashboard against its own `data` directory. Another checkout has its own launcher ownership and account/history state.

Separate Start and Stop desktop shortcuts can target `powershell.exe` with `-NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File "<checkout>\scripts\terminal-shortcut.ps1" -Action Start` or `-Action Stop`. Set their working directory to the checkout. The shortcut script displays startup errors and asks for confirmation before stopping. If Bun is available only in a separate directory, append `-BunDirectory "<directory containing bun.exe>"`.

## Initial requirements

**Prerequisites**

Use Bun 1.4.4, the version pinned in CI, the Dockerfile and the README. The launcher checks `%USERPROFILE%\.bun\bin\bun.exe` first and then `bun.exe` on PATH. If neither exists it reports “Bun is not installed. Install Bun first; see the Windows launcher guide.” Run `bun install --frozen-lockfile` once after a fresh clone.

Each cold start rebuilds the browser assets, then launches the local server hidden in the background. You do not need to type Bun commands on ordinary use.

To install a shortcut from another clone location, run once:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-dashboard-shortcut.ps1
```

To choose another port, pass `-Port 3100` to the installer or control script. The installer refuses to overwrite an existing shortcut. Moving/deleting this checkout breaks its shortcut; reinstall it from the new location.

## Operator session

The launcher handles the [operator session](OPERATOR_SESSION.md) automatically. Even without a session, a local dashboard can halt new paper openings. Positions remain open. Reset and enabling automation require a session.

- **Start (cold):** generates a fresh token, sends only its SHA-256 digest in `ALGORY_OPERATOR_TOKEN_SHA256` so a child cannot inherit a usable token, stores it DPAPI-encrypted in `data/dashboard-launcher/operator-token-<port>.json` (ACL limited to your Windows user, bound to that server process), and opens the browser already authorized through a one-time `?bootstrap=` code (the token itself never goes into a URL). The address bar loses the `?bootstrap=` part once the page has loaded. See `docs/OPERATOR_SESSION.md`, Bootstrap fallback.
- **Start (warm) and Open Dashboard:** reuse the stored token for the same running server. If the launcher cannot read a token for that exact process, it opens the plain URL and reports: *Dashboard is running but its operator session is not available to this launcher; only viewing and emergency stops are available. Stop and start the dashboard from the launcher to get an operator session.*
- If storing the token or recording ownership fails, Start stops only its own server and removes its token record. A later readiness timeout leaves the managed server available to Stop.
- **Stop Dashboard:** deletes the token file together with `owner.json`.
- The token never appears in `stdout.log`, `stderr.log`, `owner.json`, Status output or the panel.
- **ABAD button (`scripts/start-terminal.ps1`, port 3000):** starts the server the same way and opens the authorized URL. If port 3000 is already running and the button has a token for that process, it opens the dashboard; otherwise it opens nothing and says: *The terminal on port 3000 is running, but this button did not start it, so it cannot open an operator session. Stop it with ABAD Stop (or the launcher's Stop) and press this button again.*
- `scripts/enable-shadow.ps1` and `scripts/set-telegram.ps1 -Test` send the token automatically, or stop with *No operator session. Start the dashboard with the launcher first.*

## Safety and ownership

- Start does **not** authorize trading or launch the 24-hour acceptance run. Normal server startup behavior applies, including any previously configured persistent shadow observers; execution latches remain session-only.
- Stop only targets the process recorded by this launcher after matching PID, start time, executable, absolute server script and checkout root. It never kills all Bun processes or kills by port.
- A port occupied by another server is refused, not taken over. You can still use Open for a healthy paper dashboard on the selected URL, but Stop will not claim it.
- **Stopping takes local monitoring, local stop/target evaluation, recording and alert delivery offline.** The Stop button asks for confirmation. This is a process stop, not a position-flattening action or exchange order cancellation. Never rely on a closed dashboard to protect exposure.
- Process termination is not a graceful drain. SQLite recovery and application restart reconciliation still apply; paper authorization must be deliberately restored after restart.
- A mutex serializes concurrent control actions. Failed/timed-out startup leaves the owned process tracked for inspection/Stop, not blindly relaunched.
- State/logs are stored in ignored `data/dashboard-launcher/owner.json`, `operator-token-<port>.json` (encrypted), `stdout.log` and `stderr.log`. Stop deletes only `owner.json` and the token file; no other keys/DBs are deleted. Process ownership mismatch fails closed.

Optional command-line diagnostics (not needed for routine use):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/dashboard-control.ps1 -Action Status
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/dashboard-control.ps1 -Action Start -NoBrowser
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/dashboard-control.ps1 -Action Stop
```

The Windows integration test uses a fresh temporary checkout and a fake local health server. It verifies foreign-port refusal, start, duplicate-start identity, status and idempotent Stop, plus the operator token: no plaintext in the token file, a current-user-only ACL, the decrypted token accepted by the fixture server, reuse on warm start and removal on Stop, without running the actual trading dashboard or touching original data.

For account transfer or a Workbench route returning 404 after a source update, use the [current continuation handoff](CONTINUE_ALGORY.md#use-and-verify-the-local-dashboard). The BTC acceptance observer has its own process and progress window.
