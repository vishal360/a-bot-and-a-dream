# Gemini roadmap review

December 2, 2026. Gemini Neon High reviewed an anonymized design brief. It had no repository or runtime access. It prioritized contiguous replay capture and account funding corroboration, then snapshot reproducibility, then provider integrations. The first follow-up switched models automatically during high demand. Neon High was reselected and answered the final capture question. [Gemini review](https://gemini.google.com/app/6d1726a46675c851?hl=en-IN)

Gemini's first response assumed an eight-hour funding interval. Lighter documents settlement at each hour mark. Its formula's division by eight and the public rate API do not establish account rounding, fill ordering or position eligibility at the boundary. [Venue funding rules](https://docs.lighter.xyz/trading/funding) · [Local funding evidence](LIGHTER_FUNDING_EVIDENCE.md)

## Decisions

- Start with a persisted capture probe spanning a UTC hour boundary in a separate archive. Review its sequence handling and prove disk-only replay before spending another day on a long soak. The existing cloud pass exercises feed health. Gemini's proposed 24-hour persisted archive check is a later capture-system test. A flagged reconnect splits coverage, even if each side replays correctly. Public rate parity and account settlement parity require separate evidence.
- Ship exact input integrity now. The verifier binds the frozen registration to the bytes the evaluator will read. Somebody with access to an unsealed archive could still read it early. A production receipt needs independently pinned raw capture and candle anchors, gap evidence, frozen normalization and runtime identities, and a record of prior access. Millisecond fixtures can test the evaluator's tie policy. They cannot establish venue ordering finer than the source resolution.
- Keep the pre-backtest role blind to outcomes from the current run. A proposal-only fixture and a sealed-result reviewer exercise the scope rules. Integrate paid providers after the capture and funding blockers. Before paid dispatch, add versioned retained request/response transcripts and replay validation, plus budget and retry accounting. Existing Workbench artifacts and checkpoints stay compatible.
- Prioritize archive continuity and hourly funding evidence ahead of multi-scenario joint bootstrap. Joint resampling still needs to be specified and verified before a protocol relies on it.

## Verified increment

1. The isolated one-use trial now pins a canonical manifest for all six evaluator inputs. Verification uses private copies, detects equivalent JSON with changed bytes, and survives a registry reopen. [Input snapshot](BTC_PREFLIGHT_BINDING.md#registered-input-snapshot)
2. The Workbench `rehearse-role` command validates exact citations from a deterministic fake provider. The Researcher gets only proposal facts, and the Reviewer requires the exact sealed same-run synthetic result available at the cutoff. Tests cover denied scopes, future evidence, false citations, omitted fields, and attempts to add approval output. [Role rehearsal](AGENT_WORKBENCH_EVIDENCE.md#role-rehearsal)
3. The archive audit has a required-consecutive-hours option. A fixture containing two complete hours across a 20-second gap at a UTC funding boundary failed the two-hour requirement as expected. [Capture continuity check](DATA_ENGINE.md#capture-continuity-check)

The retained real tape has two complete noncontiguous UTC hours and a longest complete-minute run of 108 minutes. No new capture session, real holdout, paid role or account settlement check was started by this increment. [Current BTC roadmap](BTC_ROADMAP.md)
