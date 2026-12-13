---
phase: 01-stabilize-and-calibrate
plan: "21"
subsystem: testing
requires: []
provides: [narrow-checksum-exception, canonical-test-temp]
affects: [01-24]
requirements-completed: [STAB-01, STAB-02, STAB-07]
completed: 2026-12-13
---

# Phase 1 Plan 21 — Windows scratch paths and secret scanning

The old configuration missed a synthetic 64-hex signing key. Discovery with default rules and the two existing fixture fingerprints found one additional match, the checksum of the archived funding probe. Commit `0d53b53` requires both that exact digest and that exact manifest path, which is narrower than the proposed file-wide hex exemption. The existing cached Windows Gitleaks 8.30.1 binary matched its archive, the archive matched the release checksums, and the Linux checksum matched CI. Independent synthetic hex, AWS and PEM scans each returned 3. The history scan returned 0. No discovery report was retained.

The regression test failed on the default Windows short path before the preloads in `5ba5d29` and passed with seven assertions afterward. The root check passed with 1,275 passing and 20 skipped, including typecheck and build. The workbench passed 92 tests. Both used the default short TEMP on Windows. The CI workaround was then removed. Production guards were unchanged. Integrated and hosted checks belong to plan 24.
