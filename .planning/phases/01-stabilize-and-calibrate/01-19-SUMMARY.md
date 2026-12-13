---
phase: 01-stabilize-and-calibrate
plan: "19"
subsystem: auth
requires: [01-17, 01-20]
provides: [local-emergency-controls]
affects: [01-24, RISK-06]
requirements-completed: [STAB-08]
completed: 2026-12-13
---

# Local emergency controls

`fbeac7d` reproduced the 401 on unsigned halt in both Edge projects. `7064912` lets a local tab halt Paper, pause a Fleet bot, disable Fleet or agent automation, or lock agent promotion without a session. The five exact paths require matching loopback Host and Origin and JSON. Protected routes still require a session, including reset, enabling, orders, cancellations, risk changes and unknown routes. Bootstrap and ingestion retain their separate checks.

## Review and deviations

The plan's six-line server estimate missed a functioning pause on the mixed legacy command route. The server reads at most 4 KiB for that exception and only dispatches a fixed pause with a string ID. A pause during a global halt preserves the stronger halted status. The guard also rejects mismatched loopback origins and JSON lookalikes. No execution adapter was introduced.

An unsigned local stop cannot identify its author. Local software can forge browser headers and interrupt automation. Halt leaves open positions exposed. Fleet pause and disable suspend strategy exits too. Legacy flatten remains disabled until a dedicated reduce-only implementation is verified.

## Verification

- 42 targeted tests passed with 1,332 assertions. These cover actual Fleet pause, disable and re-enable permissions, lock, legacy pause audit, persistent halt, authorized reset, bootstrap, ingestion and token inheritance.
- Two full local Edge runs passed 26/26 each with retries off, including unsigned halt and rejected reset. The second covered the final halt-status safeguard.
- The final Windows root check passed typecheck and build with 1,307 tests passed, 20 skipped and zero failures. Workbench passed 92, research 168 and Azure helpers 38. All three PowerShell scripts parsed successfully.
- All 33 protected paths matched `2b6dffd`. No new capture or trading was performed.
