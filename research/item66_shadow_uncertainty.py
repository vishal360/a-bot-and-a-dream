"""Replay paired net uncertainty for a fixed hourly synthetic shadow-veto fixture."""

import argparse
from datetime import timedelta, timezone
import json
from pathlib import Path
from shutil import which
import subprocess
from tempfile import TemporaryDirectory, gettempdir

from btc_trial_statistics import SCHEMA, estimate
from verify_shadow_counterfactual_fixture import canonical, digest, instant, require

ROOT = Path(__file__).resolve().parents[1]
BUN = ROOT.parent / ".tools/bun-1.4.4/bun-windows-x64/bun.exe"


def bun_executable():
    """The pinned local Bun when present (operator machine), otherwise the Bun on PATH (CI)."""
    return str(BUN) if BUN.exists() else (which("bun") or "bun")


def fixture():
    plan = {
        "schema": "btc-shadow-uncertainty-fixture-v1", "synthetic": True,
        "capitalMicros": 1048576, "periodMs": 3600000, "frozenAt": "2026-01-01T00:00:00.000Z",
        "minimumPairs": 16, "minimumDisagreements": 4,
        "bootstrap": {"confidenceBps": 9500, "meanBlockPeriods": 3, "replications": 1000,
                      "seed": 6601, "minimumPeriods": 16, "minimumTrades": 4},
    }
    rows = []
    start = instant(plan["frozenAt"])
    for i in range(16):
        hour = start + timedelta(hours=i)
        def stamp(minutes):
            return (hour + timedelta(minutes=minutes)).isoformat(timespec="milliseconds") + "Z"

        veto = i % 4 < 2
        # Both lanes receive the same volatile return on agreements. It must cancel
        # before resampling; all pairs, including agreements, still pay call cost.
        pnl = -10 if veto else (1000 if i % 4 == 2 else -900)
        pair_id = f"hour-{i + 1:02d}"
        rows.append({"id": pair_id, "decidedAt": stamp(5), "closedAt": stamp(60),
                     "deterministic": "allow", "model": "block" if veto else "allow",
                     "modelRecordedAt": stamp(4), "afterCostPnlMicros": str(pnl),
                     "counterfactualRecordedAt": stamp(60), "counterfactualSha256": digest([pair_id, pnl]),
                     "modelCostMicros": "2" if veto else "4", "usageReceiptSha256": digest(["usage", pair_id])})
    return plan, rows


def bundle(plan, rows):
    return {"schema": "algory-btc-shadow-veto-v1",
            "protocol": {"candidateSha256": digest("synthetic-shadow-uncertainty"),
                         "evaluatorPlanSha256": digest(plan), "frozenAt": plan["frozenAt"],
                         "minimumPairs": plan["minimumPairs"], "minimumDisagreements": plan["minimumDisagreements"]},
            "pairs": rows}


def comparator(plan, rows):
    data = bundle(plan, rows)
    with TemporaryDirectory(prefix="shadow-uncertainty-", dir=Path(gettempdir()).resolve()) as directory:
        path = Path(directory, "comparison.json")
        path.write_bytes(canonical(data))
        as_of = rows[-1]["closedAt"] if rows else "2026-01-01T01:00:00.000Z"
        cmd = [bun_executable(), str(ROOT / "scripts/btc-shadow-veto.ts"),
               str(path.resolve()), digest(data), digest(data["protocol"]), as_of]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    require(result.returncode in (1, 3), f"shadow comparator refused: {result.stderr.strip()}")
    return json.loads(result.stdout)


def assess(plan, pairs, report):
    return assess_comparison(plan, bundle(plan, pairs), report)


def assess_comparison(plan, data, report, *, pricing_sha256=None, links_sha256=None):
    """Compute paired uncertainty from the exact bundle accepted by the calling replay."""
    pairs = data["pairs"]
    require(data["protocol"]["evaluatorPlanSha256"] == digest(plan), "uncertainty plan pin mismatch")
    require(plan["synthetic"] is True and plan["schema"] == "btc-shadow-uncertainty-fixture-v1",
            "requires synthetic uncertainty plan")
    require(report["normalizedInputSha256"] == report["inputFileSha256"] == digest(data)
            and report["protocolSha256"] == digest(data["protocol"]), "paired input or plan pin mismatch")
    # File pins are CLI envelope fields; the comparator hashes the inner report only.
    envelope = {"inputFileSha256", "reportSha256"}
    if data["schema"] == "algory-btc-shadow-veto-v2":
        require(report["schema"] == "algory-btc-shadow-veto-report-v2" and pricing_sha256 and links_sha256
                and report.get("fixturePricingFileSha256") == pricing_sha256
                and report.get("decisionLinksSha256") == links_sha256, "priced comparator evidence mismatch")
        envelope.add("fixturePricingFileSha256")
    else:
        require(data["schema"] == "algory-btc-shadow-veto-v1" and report["schema"] == "algory-btc-shadow-veto-report-v1",
                "unsupported shadow comparison")
    body = {k: v for k, v in report.items() if k not in envelope}
    require(digest(body) == report["reportSha256"] and report["counts"]["pairs"] == len(pairs),
            "paired comparator report mismatch")
    capital = plan["capitalMicros"]
    start = instant(plan["frozenAt"]).replace(tzinfo=timezone.utc)
    start_ms = int(start.timestamp()) * 1000 + start.microsecond // 1000
    step = timedelta(milliseconds=plan["periodMs"])
    series = []
    # The worker calls its two non-cash columns candidate and fundedHold. Here
    # they are numerical lanes for shadow net and no-model equity respectively.
    # We extract only their paired contrast; neither lane denotes buy-and-hold.
    shadow = baseline = capital
    points = [{"timeMs": start_ms, "candidateMicros": shadow, "fundedHoldMicros": baseline, "flatMicros": capital}]
    trips = 0
    for i, row in enumerate(pairs):
        end = start + (i + 1) * step
        require(instant(row["closedAt"]).replace(tzinfo=timezone.utc) == end
                and end - step < instant(row["decidedAt"]).replace(tzinfo=timezone.utc) < end,
                "fixture requires exactly one closed pair per grid period")
        pnl, cost = row["afterCostPnlMicros"], row["modelCostMicros"]
        deterministic = row["deterministic"]
        action = deterministic if row["model"] == "unavailable" else row["model"]
        trades = deterministic == "allow"
        trips += int(trades)
        base = None if pnl is None else (int(pnl) if trades else 0)
        net = None if pnl is None or cost is None else (int(pnl) if action == "allow" else 0) - int(cost)
        difference = None if net is None or base is None else net - base
        series.append({"pairId": row["id"], "deterministicMicros": None if base is None else str(base),
                       "shadowNetMicros": None if net is None else str(net),
                       "differenceMicros": None if difference is None else str(difference)})
        if difference is not None:
            baseline += base
            shadow += net
            points.append({"timeMs": start_ms + (i + 1) * plan["periodMs"], "flatMicros": capital,
                           "candidateMicros": shadow, "fundedHoldMicros": baseline})

    result = {"fixtureOnly": True, "reportSha256": report["reportSha256"], "planSha256": digest(plan),
              "series": series, "status": "unmeasurable", "intervalMicrosPerPair": None,
              "totalDifferenceMicros": None, "reasons": list(report["reasons"])}
    if len(points) != len(series) + 1:
        require(report["economics"] is None, "incomplete pairs must not have economics")
        return result
    # Short complete samples retain descriptive totals even though they cannot support an interval.
    econ = report["economics"]
    require(str(baseline - capital) == econ["deterministicPnlMicros"]
            and shadow - capital == int(econ["modelPnlBeforeProviderCostMicros"]) - int(econ["modelCostMicros"])
            and str(shadow - baseline) == econ["incrementalNetPnlMicros"], "paired totals differ from comparator")
    result["totalDifferenceMicros"] = str(shadow - baseline)
    request = {"schema": SCHEMA, "capitalMicros": capital, "periodMs": plan["periodMs"], "closedRoundTrips": trips,
               "points": points, "bootstrap": plan["bootstrap"]}
    stats = estimate(request)
    require(stats["excessMicros"]["fundedHold"] == result["totalDifferenceMicros"], "worker contrast mismatch")
    result["workerInputSha256"] = digest(request)
    result["reasons"] += stats["reasons"]
    if result["reasons"]:
        result["status"] = "insufficient-evidence"
        return result
    result.update(status="estimated", runtime=stats["runtime"],
                  intervalMicrosPerPair={k: v * capital for k, v in stats["intervals"]["fundedHold"].items()})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="write an exclusive new receipt instead of stdout")
    args = parser.parse_args()
    plan, rows = fixture()
    cases = {}
    for name, sample in (("full", rows), ("short", rows[:-1])):
        report = comparator(plan, sample)
        cases[name] = {"comparator": report, "uncertainty": assess(plan, sample, report)}
    result = {"schema": "item66-synthetic-paired-uncertainty-v1", "plan": plan, "pairs": rows, "cases": cases}
    text = json.dumps(result, sort_keys=True, indent=2, allow_nan=False) + "\n"
    if args.output:
        with args.output.open("x", encoding="utf-8", newline="\n") as output:
            output.write(text)
    else:
        print(text, end="")


if __name__ == "__main__":
    main()
