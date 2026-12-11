"""Screen the clock, sample and archive assumptions of a future BTC trial."""

import argparse
import json
import re
from math import ceil
from pathlib import Path
from statistics import NormalDist

from btc_trial_statistics import integer, object_fields, reject_number, unique_object
from verify_btc_signal_feasibility import HOUR, body_digest, digest, require


MAX_INPUT_BYTES = 4 * 1024 * 1024
MAX_HOURS = 24 * 366
BPS = 10_000
NORMAL = NormalDist()
RECEIPT_SCOPE = {"developmentOnly": True, "modeledFills": False, "scoredReturns": False,
                 "holdoutAuthority": False, "orderAuthority": False}


def pinned_json(path, expected):
    with path.open("rb") as stream:
        raw = stream.read(MAX_INPUT_BYTES + 1)
    require(0 < len(raw) <= MAX_INPUT_BYTES, "Input is empty or exceeds the byte limit")
    require(re.fullmatch(r"[0-9a-f]{64}", expected) and digest(raw) == expected,
            "Input differs from its exact SHA-256 pin")
    return json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object, parse_constant=reject_number,
                      parse_float=reject_number)


def opportunity_counts(receipt, candidate_id):
    require(isinstance(receipt, dict) and receipt.get("schema") == "algory-btc-signal-feasibility-report-v1",
            "Expected a Lighter development opportunity report")
    scope = object_fields(receipt.get("scope"), RECEIPT_SCOPE, "development scope")
    require(all(scope[key] is value for key, value in RECEIPT_SCOPE.items()), "Expected signal-only development scope")
    require(receipt.get("reportSha256") == body_digest({k: v for k, v in receipt.items() if k != "reportSha256"}),
            "Development receipt body digest mismatch")
    blocks = receipt.get("blocks")
    require(isinstance(blocks, list) and 3 <= len(blocks) <= 36, "Expected at least three development blocks")
    previous_end = block_hours = 0
    counts = []
    for block in blocks:
        require(isinstance(block, dict), "Invalid development block")
        start = integer(block.get("fromMs"), previous_end, 8_640_000_000_000_000, "development start")
        end = integer(block.get("toMs"), start + HOUR, 8_640_000_000_000_000, "development end")
        hours = (end - start) // HOUR
        require(start % HOUR == end % HOUR == 0 and 24 <= hours <= MAX_HOURS and block_hours in (0, hours),
                "Development blocks must be disjoint, hourly aligned and equal in length")
        previous_end, block_hours = end, hours
        candidates = block.get("candidates")
        require(isinstance(candidates, list) and all(isinstance(row, dict) for row in candidates), "Invalid candidate rows")
        matches = [row for row in candidates if row.get("id") == candidate_id]
        require(len(matches) == 1, "Each block must contain the candidate exactly once")
        row = matches[0]
        cycles = integer(row.get("completedSignalCycles"), 0, hours // 2, "completed signal cycles")
        entries, exits = row.get("entries"), row.get("exits")
        require(isinstance(entries, list) and isinstance(exits, list) and len(exits) == cycles
                and len(entries) in (cycles, cycles + 1), "Cycle count disagrees with entries or exits")
        last = start
        for times in zip(entries, exits):
            for time in times:
                last = integer(time, last + HOUR, end - HOUR, "signal event")
                require(last % HOUR == 0, "Signal event must be hourly aligned")
        if len(entries) > cycles:
            terminal = integer(entries[-1], last + HOUR, end - HOUR, "terminal entry")
            require(terminal % HOUR == 0, "Terminal entry must be hourly aligned")
        counts.append(cycles)
    return block_hours, counts


def illustrative_cycle_floor(spec):
    if spec is None:
        return None
    object_fields(spec, ("netMarginMilliBps", "pairedStddevMilliBps", "effectiveSampleBps",
                         "familyOneSidedAlphaBps", "attempts", "targetPowerBps"), "power scenario")
    margin = integer(spec["netMarginMilliBps"], 1, 10_000_000, "after-cost margin above the effect floor")
    sigma = integer(spec["pairedStddevMilliBps"], 1, 10_000_000, "paired standard deviation")
    effective = integer(spec["effectiveSampleBps"], 1, BPS, "effective sample fraction")
    alpha = integer(spec["familyOneSidedAlphaBps"], 1, 1000, "family one-sided alpha") / BPS
    attempts = integer(spec["attempts"], 1, 1000, "candidate attempts")
    power = integer(spec["targetPowerBps"], 5001, 9999, "power target") / BPS
    critical = NORMAL.inv_cdf(1 - alpha / attempts) + NORMAL.inv_cdf(power)
    return ceil((critical * sigma / margin) ** 2 * BPS / effective)


def ceiling_ratio(a, b):
    return (a + b - 1) // b


def assess(receipt, assumptions, receipt_pin, assumptions_pin):
    object_fields(assumptions, ("schema", "candidateId", "windowHours", "nonScoringHours", "depthWarmupHours",
                                "minimumCycles", "cycleCompletionBps", "rawArchiveBytesPerHour",
                                "maxContinuousCaptureHours", "maxRawArchiveBytes", "powerScenario"), "budget assumptions")
    require(assumptions["schema"] == "algory-btc-trial-budget-assumptions-v1", "Unsupported assumptions schema")
    candidate = assumptions["candidateId"]
    require(isinstance(candidate, str) and re.fullmatch(r"[a-z0-9][a-z0-9-]{0,99}", candidate), "Invalid candidate ID")
    window = integer(assumptions["windowHours"], 1, MAX_HOURS, "window hours")
    warmup = integer(assumptions["nonScoringHours"], 0, window - 1, "non-scoring hours")
    depth_warmup = integer(assumptions["depthWarmupHours"], 0, warmup, "depth warmup hours")
    count_floor = integer(assumptions["minimumCycles"], 1, MAX_HOURS, "minimum cycles")
    completion = integer(assumptions["cycleCompletionBps"], 1, BPS, "cycle completion assumption")
    byte_rate = integer(assumptions["rawArchiveBytesPerHour"], 1, 2**53 - 1, "raw archive bytes hourly")
    max_hours = integer(assumptions["maxContinuousCaptureHours"], 1, MAX_HOURS, "continuous recorder ceiling")
    max_bytes = integer(assumptions["maxRawArchiveBytes"], 1, 2**53 - 1, "raw archive budget")
    power_floor = illustrative_cycle_floor(assumptions["powerScenario"])
    block_hours, counts = opportunity_counts(receipt, candidate)
    rate_numerator, rate_denominator = min(counts) * completion, block_hours * BPS
    active_hours = window - warmup
    capture_hours = active_hours + depth_warmup
    budget_hours = min(max_hours, max_bytes // byte_rate)

    def requirements(cycles):
        if not rate_numerator:
            return None
        hours = ceiling_ratio(cycles * rate_denominator, rate_numerator)
        return {"cycles": cycles, "windowHours": hours + warmup, "captureHours": hours + depth_warmup,
                "rawArchiveBytes": str((hours + depth_warmup) * byte_rate)}

    weakest_projection = active_hours * rate_numerator // rate_denominator
    reasons = []
    if weakest_projection < count_floor:
        reasons.append("projected-cycles-below-minimum")
    if power_floor is not None and weakest_projection < power_floor:
        reasons.append("projected-cycles-below-illustrative-power-target")
    if capture_hours > max_hours:
        reasons.append("continuous-capture-ceiling")
    if capture_hours * byte_rate > max_bytes:
        reasons.append("raw-archive-budget")
    body = {
        "schema": "algory-btc-trial-budget-report-v1",
        "scope": "development-planning-only", "scoringAuthorized": False, "executionAuthorized": False,
        "developmentReceiptSha256": receipt_pin, "assumptionsSha256": assumptions_pin,
        "candidateId": candidate, "developmentBlockHours": block_hours, "developmentCycles": counts,
        "assumptions": assumptions, "projectedCyclesAtPlannedWindow": weakest_projection,
        "maximumProjectedCyclesWithinCaptureBudget": max(0, budget_hours - depth_warmup) * rate_numerator // rate_denominator,
        "plannedCaptureHours": capture_hours, "plannedRawArchiveBytes": str(capture_hours * byte_rate),
        "minimumRequirementsByCount": requirements(count_floor), "illustrativePowerCycleFloor": power_floor,
        "minimumRequirementsByPower": requirements(max(count_floor, power_floor)) if power_floor is not None else None,
        "status": "outside-assumptions" if reasons else "unknown-power" if power_floor is None else "within-assumptions",
        "reasons": reasons,
    }
    return {**body, "reportSha256": body_digest(body)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("receipt_sha256")
    parser.add_argument("assumptions", type=Path)
    parser.add_argument("assumptions_sha256")
    args = parser.parse_args()
    try:
        report = assess(pinned_json(args.receipt, args.receipt_sha256), pinned_json(args.assumptions, args.assumptions_sha256),
                        args.receipt_sha256, args.assumptions_sha256)
    except (OSError, ValueError, UnicodeError, RecursionError) as error:
        parser.exit(2, f"BTC trial budget refused: {error}\n")
    print(json.dumps(report, indent=2, allow_nan=False))
    return 0 if report["status"] == "within-assumptions" else 1


if __name__ == "__main__":
    raise SystemExit(main())
