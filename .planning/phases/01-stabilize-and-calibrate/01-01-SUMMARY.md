---
phase: 01-stabilize-and-calibrate
plan: 01
subsystem: research-python-env
tags: [python, uv, lockfile, reproducibility, supply-chain]
requires: []
provides:
  - "research/pyproject.toml virtual uv project with exact pins and a reporting group"
  - "research/uv.lock universal hashed lock (53 packages, 344 sha256)"
  - "research/.python-version pin 3.12"
affects:
  - "01-02 (alias-refusal tests run under this env)"
  - "01-06 (README documents the one command)"
  - "01-08 (CI matrix runs uv sync --locked)"
tech-stack:
  added: ["uv 0.13.15 (project/lock tooling)", "duckdb 1.5.6", "pandas 2.3.3", "statsmodels 0.15.0", "nautilus_trader 1.231.0"]
  patterns: ["virtual uv project (package = false) next to flat research scripts", "--locked installs enforce per-file sha256"]
key-files:
  created:
    - research/pyproject.toml
    - research/uv.lock
    - research/.python-version
  modified: []
decisions:
  - "Research Python env is locked by research/uv.lock (universal, hashed); requirements.txt stays byte-identical because its sha256 is part of engine identities"
  - "arch 8.0.0 approved by operator as genuine bashtage/arch after PyPI check (slopcheck TYPOSQUAT_RISK was a name-similarity false positive)"
metrics:
  duration: "about 6 min"
  completed: 2026-12-12
  tasks: 2
  files: 3
---

# Phase 1 Plan 01: Hashed uv research environment Summary

A virtual uv project in `research/` locks the research Python 3.12 environment (arch 8.0.0, numpy 2.5.5, scipy 1.18.1, duckdb 1.5.6, pandas 2.3.3, statsmodels 0.15.0, nautilus_trader 1.231.0, plus quantstats 0.0.86 in the `reporting` group) in a universal lock with 344 sha256 hashes. `uv sync --project research --locked --group reporting` rebuilds it.

## Tasks

| Task | Name | Commit | Files |
| ---- | ---- | ------ | ----- |
| 1 | Package legitimacy check for arch | none (verification only) | none |
| 2 | Create the uv project, lock with hashes, sync on 3.12 | c3156a2 | research/pyproject.toml, research/uv.lock, research/.python-version |

### Task 1: arch legitimacy (operator approved)

The orchestrator checked the PyPI record for arch 8.0.0: uploaded 2025-10-21, summary "ARCH for Python", author Kevin Sheppard <kevin.k.sheppard@gmail.com>, homepage and repository https://github.com/bashtage/arch. The operator replied "approved" before any lock or sync ran. This mitigates T-01-02.

### Task 2: verification results

- `uv lock --project research`: resolved 53 packages on CPython 3.12.16. Every pin resolved to its exact version; no pin was loosened.
- `uv sync --project research --locked --group reporting`: created `research/.venv` (git-ignored; `git status --porcelain research/.venv` is empty).
- `uv lock --check --project research`: exit 0.
- Import smoke: printed `ok` (Python 3.12.16, pandas 2.3.3, statsmodels 0.15.0, nautilus_trader 1.231.0, arch 8.0.0, duckdb 1.5.6).
- `grep -c sha256 research/uv.lock`: 344.
- Wheel coverage in the lock: arch, numpy, scipy, duckdb, pandas, statsmodels, nautilus_trader and pyarrow each have a cp312 `win_amd64` wheel and a cp312 manylinux x86_64 wheel. `uvloop` carries the marker `sys_platform != 'win32'`.
- `research/requirements.txt`, `research/requirements-reporting.txt` and `research/btc_trial_statistics.py`: no diff. sha256 of requirements.txt stays `29153b2f...5b9e`, requirements-reporting.txt stays `968d3f33...3f6a`.
- The 18 observer-pinned files: `git diff --name-only 8c451e3` prints nothing.
- Python suite (`uv run --project research --locked --no-sync python -B -m unittest discover -s research -p "test_*.py"`): **Ran 159 tests, 2 errors, 0 failures, 0 skips.** The two errors are the expected alias refusals (`ValueError: Archive root resolves through an alias`) in `test_collect_lighter_free_depth.FreeDepthCollectionTest.test_frozen_hour_population_is_complete_and_cannot_be_substituted` and `test_combine_lighter_depth_archives.CombineDepthArchivesTest.test_packs_exact_hour_bytes_and_rejects_overlapping_or_missing_days`. Plan 01-02 owns them. The 2 duckdb skips from the old env are gone.

## Deviations from Plan

None. The plan ran as written.

Note: git on this machine has `core.autocrlf=true`, so it warned that LF will become CRLF in the working copy of the three new files. The committed blobs are LF. uv reads both line endings, and `uv lock --check` passed.

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: research/pyproject.toml
- FOUND: research/uv.lock
- FOUND: research/.python-version
- FOUND: commit c3156a2
