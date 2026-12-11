"""Compare the signed BTC fixture rule to the sealed Stage A schedule, without scoring a trial.

Run from the repository root: python -B research/verify_failed_auction_schedule.py
Requires the retained local development artifacts and pinned Windows Bun from the job drills.
"""
import io
import json
import subprocess
import tempfile
import zipfile
from pathlib import Path

from verify_failed_auction_signed_inputs import verify_signed_inputs, protected_state
from verify_failed_auction_trace import ARCHIVE, BUN, DATA, RULE, check, sha

BUN_SHA = "cb1d8e6564e655e49d30cead359750a1cbbd12f42651caa4b62244d7bd93c244"
ZIP_SHA = "41aac7f81ca38039ee5d8468e1b3bdba86aac82637f2a572af5d2e04d6ec39f2"
PLAN_SHA = "2a22a22d556bcfe49a6932ca66c7f860bdefc733af988773c4490b42eb75ae9e"
SOURCE_SHA = "d4895a98c999a8c4404fab1dce3eab417a9e779c3b631043dd4fb78c0dfb4bbf"
SOURCE_MEMBER = "src/btc-stage-a-candidates.ts"
HOUR_MS = 3_600_000

# Bun imports only the verified copy of the self-contained TypeScript ZIP member. No scorer,
# workspace, trial registry, or permission to submit a job is passed to the subprocess.
RUNNER = """
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [file, sourcePin] = process.argv.slice(1);
if (Bun.SHA256.hash(readFileSync(file),'hex') !== sourcePin) throw new Error('Archived source pin mismatch');
const { fundedDevelopmentSchedule } = await import(pathToFileURL(file).href);
const {family, tapes} = JSON.parse(await Bun.stdin.text());
const result = {};
for (const [name, bars] of Object.entries(tapes)) {
  const input = bars.map(({high, low, close}) => ({high: BigInt(high), low: BigInt(low), close: BigInt(close)}));
  result[name] = fundedDevelopmentSchedule(input, family);
}
process.stdout.write(JSON.stringify(result));
"""


def archived_source():
    zip_bytes = (ARCHIVE / "reproduction-complete.zip").read_bytes()
    check(sha(zip_bytes) == ZIP_SHA, "Reproduction ZIP pin mismatch")
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as archive:
        check(archive.namelist().count(SOURCE_MEMBER) == 1, "Missing or duplicate strategy module")
        source = archive.read(SOURCE_MEMBER)
    plan = (ARCHIVE / "plan.json").read_bytes()
    check(sha(plan) == PLAN_SHA, "Archived plan pin mismatch")
    declared = [r["sha256"] for r in json.loads(plan)["engine"]["sources"] if r["file"] == SOURCE_MEMBER]
    check(declared == [SOURCE_SHA] and sha(source) == SOURCE_SHA, "Rule differs from the frozen engine source")
    check((ARCHIVE / "reproduction-checkout" / SOURCE_MEMBER).read_bytes() == source,
            "Reproduction checkout and verified ZIP member differ")
    return source


def synthetic_tapes(count):
    # Hour 6: exactly at the inclusive top-quartile boundary. Hour 10 is the would-be
    # same-decision re-entry. Hour 11 is a distinct, legitimate later signal while flat.
    first, exit_signal, next_signal = (96, 112, 108), (92, 112, 107), (88, 112, 106)
    # Expected signals and long intervals [entry open, exit open) are hand-labelled,
    # not obtained from an implementation of the strategy state machine.
    cases = {
        "exit-and-next-signal": ({6:first, 10:exit_signal, 11:next_signal}, [6,10,11], [(7,11),(12,16)]),
        "exit-signal-only": ({6:first, 10:exit_signal}, [6,10], [(7,11)]),
        "no-exit-signal": ({6:first, 11:next_signal}, [6,11], [(7,11),(12,16)]),
        "six-hour-window": ({0:(88,112,105), 6:first, 7:(94,114,109)}, [7], [(8,12)]),
        "warmup": ({5:first}, [], []),
        "equal-prior-low": ({6:(100,112,110)}, [], []),
        "equal-reclaim": ({6:(96,100,100)}, [], []),
        "below-top-quartile": ({6:(96,112,107)}, [], []),
    }
    tapes, labels = {}, {}
    for name, (changes, signals, spans) in cases.items():
        bars = []
        for hour in range(count):
            low, high, close = changes.get(hour, (100,112,108))
            # Prices are invented integer units; timestamps are synthetic hours from epoch.
            bars.append(dict(timeMs=hour*HOUR_MS, open=(low+high)//2, high=high, low=low, close=close))
        tapes[name] = bars
        labels[name] = {"qualifyingCloses":signals, "longIntervals":spans}
    return tapes, labels


def check_positions(bars, label, result, rule):
    lookback = rule["priorLowHours"]
    signals = []
    for i in range(lookback, len(bars)):
        floor = min(b["low"] for b in bars[i-lookback:i])
        b = bars[i]
        if b["low"] < floor < b["close"] and 4*(b["close"]-b["low"]) >= 3*(b["high"]-b["low"]):
            signals.append(i)
    check(signals == label["qualifyingCloses"], "Fixture signals do not exercise their labelled boundaries")
    positions = result["positions"]
    check(result["first"] == lookback+1 and len(positions) == len(bars), "Unexpected first eligible open or length")
    expected = [False]*len(bars)
    for begin, end in label["longIntervals"]:
        check(begin-1 in signals and end-begin == rule["holdHours"], "Expected interval contradicts signed spec")
        expected[begin:end] = [True]*(end-begin)
    for hour, (want, got) in enumerate(zip(expected, positions, strict=True)):
        check(got is want, f"Position at open {hour}: expected {want}, got {got}")
    return {"comparedOpens":len(positions), "qualifyingCloses":signals, "longIntervals":label["longIntervals"],
            "actualLongOpens":[i for i, value in enumerate(positions) if value]}


def main():
    check(sha(BUN.read_bytes()) == BUN_SHA, "Bun executable differs from the retained pin")
    directory = Path(tempfile.mkdtemp(prefix="item58-archived-auction-schedule-", dir=DATA))
    print(directory, flush=True)
    before = protected_state()
    signed = verify_signed_inputs()
    spec = signed["spec"]
    rule = spec["rule"]
    check(rule == {"family":RULE,"priorLowHours":6,"signal":"low-below-prior-low-and-close-above-prior-low",
                     "closeLocation":"top-quartile","entry":"next-open-long","exitDecisionReentry":False,"holdHours":4},
            "Unsupported signed rule")
    source = archived_source()
    tapes, labels = synthetic_tapes(spec["bars"])
    inputs = json.dumps({"family":rule["family"],"tapes":tapes}, separators=(",",":")).encode()
    (directory / "synthetic-bars.json").write_bytes(inputs)
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        module = Path(tmp) / "btc-stage-a-candidates.ts"
        cmd = [str(BUN), "-e", RUNNER, str(module), SOURCE_SHA]
        module.write_bytes(source + b"\n")
        refused = subprocess.run(cmd, input=inputs, capture_output=True, timeout=30, cwd=tmp)
        check(refused.returncode != 0 and not refused.stdout and b"error: Archived source pin mismatch" in refused.stderr,
                "Substituted module did not fail the pre-import check")
        (directory / "source-refusal.log").write_bytes(refused.stderr)
        module.write_bytes(source)
        executed = subprocess.run(cmd, input=inputs, capture_output=True, timeout=30, cwd=tmp)
        check(executed.returncode == 0, executed.stderr.decode(errors="replace"))
    (directory / "positions.json").write_bytes(executed.stdout)
    results = json.loads(executed.stdout)
    check(results.keys() == labels.keys(), "Unexpected tapes in archived output")
    comparisons = {name:check_positions(tapes[name], label, results[name], rule) for name, label in labels.items()}
    after = protected_state()
    check(before == after, "Operator registry or archived BTC input changed")
    report = {"schema":"btc-archived-failed-auction-schedule-check-v1","syntheticBarsOnly":True,
              "scored":False,"newTrial":False,"signedInputs":signed,"archiveZipSha256":ZIP_SHA,
              "archivePlanSha256":PLAN_SHA,"sourceMember":SOURCE_MEMBER,"sourceSha256":SOURCE_SHA,
              "sourceSubstitutionRefusedBeforeImport":True,"bunSha256":BUN_SHA,
              "syntheticBarsSha256":sha(inputs),"positionsSha256":sha(executed.stdout),
              "comparisons":comparisons,"matchedOpens":sum(c["comparedOpens"] for c in comparisons.values()),
              "protectedBefore":before,"protectedAfter":after}
    (directory / "evidence.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")
    print("Verified archived source:", SOURCE_SHA)
    print("Matched", report["matchedOpens"], "opens across", len(tapes), "synthetic tapes.")
    print("Qualifying closes and actual long opens:", comparisons["exit-and-next-signal"])
    print("Protected registry trial count:", after["operatorRegistry"]["trialCount"])


if __name__ == "__main__":
    main()
