---
phase: 01-stabilize-and-calibrate
plan: "20"
subsystem: testing
requires: []
provides: [bounded-browser-readiness]
affects: [01-19, 01-24]
requirements-completed: []
completed: 2026-12-13
---

# Phase 1 Plan 20 — Browser readiness

Commit `673cd12` moves 11 readiness waits in 10 specs to a shared helper. Each server start adds 30 seconds to the test budget and a 30-second health poll. Early process exits report code or signal. Lazy getters support both banner-based addresses. The diagnostic excludes raw server output, fragments and query strings. Playwright retries remain off. The spent-code scenario uses a protected reset.

Two complete Edge runs under default Windows TEMP each passed all 24 existing cases. Each run exited 1 with two failures in the new 01-19 regression. Desktop and mobile received 401 when expecting 200 for an unsigned halt. No readiness timeout occurred. After 01-19, two complete local runs passed 26/26 each with retries off. See 01-24 for hosted results.
