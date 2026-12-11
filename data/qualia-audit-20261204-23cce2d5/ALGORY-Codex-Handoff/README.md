# ALGORY Codex handoff

Extract the RAR and open the `ALGORY-Codex-Handoff` folder in Codex. Read `Trading Research.md` for the visible conversation. Start with `algory-direction-review/review.md`, `carbon4-master-playbook.md`, and `roadmap-delta.md` for the work itself. Qualia links are preserved in the transcript as references; open the matching local files instead. The original reproducible review archive and its experiment manifest are included alongside the expanded files.

## Code and evidence

- `algory-direction-review/upstream/` is a filtered, read-only reference snapshot of public ALGORY commit `1429675713a9afb08bd8ed291252715b0875d5ca`. It has no Git metadata and excludes data exports, nested archives, and credential-shaped files. Use a fresh checkout of that public revision if you need Git history or an omitted upstream fixture. Public access does not establish a redistribution or reuse license.
- `plan-capacity.patch` and `carbon4-critical-fixes.patch` are separate proposals against the same pinned source. Each was checked independently with `git apply --check`. Neither is applied. They overlap; do not blindly stack them.
- `algory-qualia-results/` holds earlier notebooks, code, manifests, tests, and permitted results. Earlier notebooks under this directory preserve cells but clear saved outputs. Some historical notebooks and verification scripts require omitted inputs and cannot be rerun unchanged. `handoff-manifest.json` lists exact packaged file hashes and omitted paths.

## Boundaries

This is a project handoff, not a full Qualia workspace or activity export. The transcript is the last supplied visible chat export and ends at the prior Codex handoff instructions. Separate reviewer chat transcripts, interactive Knowledge, and full tool output are not included; reviewer reports, the blind pre-read, and selected experiment logs are. Raw third-party market data, reserved validation outcomes, sealed reviewer material from the earlier checks, private data, credentials, and prospective holdouts are not included.

Suggested Codex prompt: “Read this folder and summarize the current state and highest-priority offline fixes. Treat the two patches as proposals and verify the boundaries before editing. Stay flat. Do not score reserved or prospective outcomes, call venue or trading services, or apply code to the reference snapshot.”
