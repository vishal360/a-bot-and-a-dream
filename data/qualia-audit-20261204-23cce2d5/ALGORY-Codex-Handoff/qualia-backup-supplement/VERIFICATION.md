# Available verification activity

This index points to retained research records rather than full platform telemetry. Paths below are relative to the handoff folder.

| Activity | Record |
| --- | --- |
| Pinned source, initial plan audit and test results | `algory-direction-review/review.md`, `experiments/plan/` under that folder, and its `experiment-manifest.json` (C-263d6270dfc7, C-2b2a4ba9152c). |
| Independent blind reading | `algory-direction-review/experiments/carbon4/blind-preread.md` and `carbon4-independent-review.md` under the review folder. These are reviewer artifacts, not chats. |
| Carbon 4 discriminator reruns | `algory-direction-review/experiments/carbon4/run-1.json` and `run-2.json` (C-fb3bb0359550). |
| Proposed Carbon 4 patch regression suite | `algory-direction-review/experiments/carbon4/patch-verification.log` (C-64677058ab85). |
| Reproduction commands, environment, seeds, run limitations | `algory-direction-review/experiment-manifest.json` and companion reports. |
| First handoff extraction | Fresh extraction verified 602 files; prior RAR SHA-256 `5070b953468e8caef6005323cf658bd7ce9e85e44342f33fcf80e9966e85a6e1` (C-596e94b05f2e). Both patches were checked independently against the filtered pinned reference without applying them. |
| This expanded handoff | Fresh extraction of the new RAR is compared to `expanded-backup-manifest.json`; the original `handoff-manifest.json` is preserved as the previous edition’s inventory. |
