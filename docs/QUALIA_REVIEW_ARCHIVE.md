# Carbon 4 P0-P8 playbook and Qualia review archive

The [complete retained December 4 review archive](../data/qualia-audit-20261204-23cce2d5/) is tracked in Git at its original path. It contains **634 files (8,682,076 bytes)**, including the expanded handoff, its compressed review export, and the local verification readbacks. The archive is historical: use the [BTC roadmap](BTC_ROADMAP.md#backlog) for current checklist status (44/83 at the December 12 checkpoint), and the [engineering transfer](ALGORY_AGENT_TRANSFER.md) for current acceptance criteria.

## Start here

- [Carbon 4 master playbook][playbook]: the step-by-step P0-P8 build, verification, and stop rules, including the suggested execution order and effort budget.
- [Roadmap delta][delta]: phase-by-phase sequencing and proposed gate changes.
- [Carbon 4 independent review][review]: findings, disagreement with the first pass, discriminator checks, and repair priorities.
- [Expanded handoff README][handoff] and [visible conversation][transcript]: the original intake order and what was retained. No separately identifiable Astra roadmap was found in this archive.

## Companion material

- [Direction review directory][direction]: architecture, replay, statistics, critic, operations, research brief, experiment manifest, notebooks and experiment outputs, advisory patches, the compressed export, and a reference copy of the earlier ALGORY source.
- [Earlier Qualia results][results] and [backup supplement][supplement]: earlier notebooks, scripts, tables, claim coverage, and verification excerpts.
- [Handoff manifest][manifest], [expanded backup manifest][expanded], and [local replay readbacks][readbacks]: the imported file inventory and the independent checks retained with it. These manifests describe the archive at intake, not the current repository.

The original handoff distinguishes retained results from omitted material, including raw third-party feeds, private material, prospective holdouts, and reviewer conversations outside the supplied visible export. The archived patches are proposals against the older reference checkout. Current implementation decisions are in the [direction review](ALGORY_DIRECTION_REVIEW.md) and [continuation handoff](CONTINUE_ALGORY.md).

The historical upstream snapshot includes its own Git line-ending rules. If Git reports line-ending-only changes in that snapshot, add `data/qualia-audit-20261204-23cce2d5/** -text !eol` to the repository-local `.git/info/attributes` to keep comparisons byte-for-byte.

[playbook]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/algory-direction-review/carbon4-master-playbook.md
[delta]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/algory-direction-review/roadmap-delta.md
[review]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/algory-direction-review/carbon4-independent-review.md
[handoff]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/README.md
[transcript]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/Trading%20Research.md
[direction]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/algory-direction-review/
[results]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/algory-qualia-results/
[supplement]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/qualia-backup-supplement/
[manifest]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/handoff-manifest.json
[expanded]: ../data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/expanded-backup-manifest.json
[readbacks]: ../data/qualia-audit-20261204-23cce2d5/replay-check/
