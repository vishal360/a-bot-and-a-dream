# Feed acceptance root witness

## Problem

`scripts/accept-lighter.ts` used to replay the newest captures in the bounded evidence ring as standalone roots. A capture rolls every 2,000 frames and the ring keeps only the newest four. On a long healthy connection the snapshot-rooted first capture (`<epoch>`) is therefore evicted, and the surviving successors (`<epoch>-rN`) start with book updates that cannot replay alone ("Sequence gap: snapshot required"). The run then failed even when the feed and clock were healthy. A read-only check of a local BTC epoch with 84 rolled captures showed exactly this for all four surviving fragments.

## Fix

- **Witness.** `RootWitness` (`src/lighter-evidence.ts`) runs in the stream's synchronous post-record update hook. The first time the stream is healthy, it exports the current connection's root capture, which is a genuine bounded snapshot-rooted prefix, before any later roll can evict it. It validates the prefix immediately:
  - source URL, `marketStats: true` and `staleMs: 5000`;
  - the exact market universe resolved from metadata;
  - an independent `replayCapture` that must be snapshot-rooted and stats-covered for every market.
- **Selection.** At finalization, `selectCaptureChecks` produces at most four checks: the witness first, then standalone roots still in the ring (newest first). Successor fragments are excluded and counted, never treated as roots. If the witness root is still in the ring, the witness must be an exact prefix of its later export; the longer export is then used as the artifact.
- **Report.** Each passing check's capture is written and hash-recorded as before, so existing inspection replays and hash-checks it unchanged. The report adds `captureWitness`: root ID, retained frames, whether the root was still in the ring, excluded successor count, omitted roots and any witness error.

## Fails closed

- No witness retained, root evicted before the witness could be taken, tampered witness, witness not a prefix of the later root, wrong market universe, or a root that is not snapshot-rooted or stats-covered: the check fails and the sample fails.
- A very fast first rollover that pushes the first stats frame into a successor leaves the root without stats coverage, so the witness fails rather than borrowing a successor.
- There is no fallback to a successor, a synthetic snapshot or a waived recording failure. Acceptance thresholds, the recording-failure latch and runtime sample checks are unchanged.

## Scope

Feed acceptance samples rooted evidence; it does not replay the whole run. Continuous execution coverage is qualified separately by the archive audit (`scripts/audit-archive.ts`), which stitches rolled successors only with evidence.

Tests: `tests/lighter-acceptance-witness.test.ts` (synthetic stream and ring, including a roll past the ring size that fails the old path).
