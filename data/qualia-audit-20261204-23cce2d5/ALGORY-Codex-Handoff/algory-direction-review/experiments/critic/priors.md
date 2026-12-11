# Blind critic precommit

Written before reading any other review outputs. Source inspected so far: README and upstream implementation/reuse documents at `1429675713a9afb08bd8ed291252715b0875d5ca`.

I would start with the existing terminal as operator host and canonical journal, an extracted versioned replay/evidence contract, then an independently authored offline mechanics comparator. The strongest failure case is correlated implementations or proof of adapter correctness displacing proof of ledger correctness. Demand a seeded accounting defect that the comparison detects and an invariant checker that sees canonical states, not just totals.

Keep the monolith if extraction buys no proven behavioral difference, operational simplification, or independent implementation. A separate worker can be worthwhile when it breaks correlated transitive dependencies or provides a measured workflow improvement. Porting the terminal risks silently losing release policy or evidence lineage; a clean-room research control should remain a contender if the existing code cannot produce deterministic transitions without application state.

Stressors: venue gate never opens => stop venue-specific validation and preserve offline mechanics, recovery and traceable evidence; negligible trades => no efficacy promotion, no post hoc threshold cuts; backend changes => reproduce portable state/transaction invariants and invalidate results when economic semantics change. A corpus of held-back, independently expected transition states and one-fault mutants is higher value than a strategy sweep.
