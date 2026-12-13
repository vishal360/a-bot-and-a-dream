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

Server startup rejects the plaintext variable and accepts a lowercase SHA-256 digest. Client helpers still send the token in a header. All 41 targeted tests passed on Windows, including child, Worker and nested spawn probes. A digest used as a bearer credential was refused. The workbench uses an explicit allowlist and rclone filters both variables. The pinned ResearchJobs Worker at `src/research-jobs.ts:155` still uses its default environment. It can inherit a digest, never the launcher plaintext. The explicit environment decision remains open for that site. The statistics subprocess is outside the server call graph.
