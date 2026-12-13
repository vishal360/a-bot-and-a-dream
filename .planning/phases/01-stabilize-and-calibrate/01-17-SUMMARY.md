---
phase: 01-stabilize-and-calibrate
plan: "17"
subsystem: operator
requires: []
provides: [operator-cleanup]
affects: [01-24]
requirements-completed: []
completed: 2026-12-13
---

# Phase 1 Plan 17 — Digest-only startup and process isolation

Server startup rejects the plaintext variable and accepts a lowercase SHA-256 digest. Client helpers still send the token in a header. All 41 targeted tests passed on Windows, including child, Worker and nested spawn probes. A digest used as a bearer credential was refused. The workbench uses an explicit allowlist and rclone filters both variables. The pinned ResearchJobs Worker at `src/research-jobs.ts:155` still uses its default environment. It can inherit a digest, never the launcher plaintext. On 2026-12-13 the operator accepted this one exception to preserve the frozen engine identity. A fresh run of the inheritance, operator session and rclone tests passed 27 tests and 198 assertions. The digest was refused as a credential while the matching token succeeded. The statistics subprocess is outside the server call graph.
