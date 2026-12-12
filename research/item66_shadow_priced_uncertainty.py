"""Replay the synthetic uncertainty grid through v2 decision links and frozen pricing."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from item66_shadow_uncertainty import ROOT, assess_comparison, bun_executable, fixture
from verify_shadow_counterfactual_fixture import canonical, digest, require, unique_keys


def create_fixture(directory):
    """The generator creates a new directory; it never adopts or overwrites a run."""
    plan, pairs = fixture()
    with TemporaryDirectory(prefix="priced-series-input-") as tmp:
        source = Path(tmp, "source.json")
        source.write_bytes(canonical({"plan": plan, "pairs": pairs}))
        subprocess.run([bun_executable(), str(ROOT / "research/item66_shadow_priced_series.ts"),
                        str(directory.resolve()), str(source.resolve())], check=True,
                       stdout=sys.stderr, timeout=60)
    return sha256((directory / "manifest.json").read_bytes()).hexdigest()


def read_pinned_json(path, expected):
    raw = path.read_bytes()
    require(sha256(raw).hexdigest() == expected, f"{path.name} differs from its independent pin")
    return json.loads(raw, object_pairs_hook=unique_keys)


def artifact(directory, pin):
    name = pin["file"]
    require(isinstance(name, str) and Path(name).name == name and name not in ("", ".", ".."),
            "expected a local fixture filename")
    return directory / name


def replay(directory, manifest_sha256, scenario):
    """A refused comparator has no report; never call the statistics worker on that input."""
    require(scenario in ("genuine", "wrongRate", "missingUsage"), "unknown fixture scenario")
    directory = directory.resolve(strict=True)
    manifest = read_pinned_json(directory / "manifest.json", manifest_sha256)
    case = manifest[scenario]
    ledger, bundle_pin = case["ledger"], case["bundle"]
    pricing, links = manifest["pricing"], manifest["links"]
    bundle_path = artifact(directory, bundle_pin)
    data = read_pinned_json(bundle_path, bundle_pin["sha256"])
    plan, pairs = fixture()
    require(data["schema"] == "algory-btc-shadow-veto-v2" and
            data["protocol"]["evaluatorPlanSha256"] == digest(plan), "expected priced v2 uncertainty fixture")
    # Keep the original opportunity series. Costs and their receipts must instead
    # come from the chosen snapshot: they are what the comparator is being tested on.
    def opportunity(row):
        return {k: v for k, v in row.items() if k not in ("modelCostMicros", "usageReceiptSha256")}
    require(list(map(opportunity, data["pairs"])) == list(map(opportunity, pairs)),
            "opportunities differ from the frozen uncertainty fixture")
    args = [bun_executable(), str(ROOT / "scripts/btc-shadow-veto.ts"), str(bundle_path), bundle_pin["sha256"],
            manifest["protocolSha256"], manifest["asOf"], "--ledger", str(artifact(directory, ledger)),
            ledger["sha256"], "--decision-links", str(artifact(directory, links)), links["sha256"],
            "--fixture-pricing", str(artifact(directory, pricing)), pricing["sha256"]]
    run = subprocess.run(args, capture_output=True, text=True, timeout=30)
    if run.returncode not in (1, 3):
        require(not run.stdout, "refused comparator emitted report bytes")
        raise ValueError(run.stderr.strip() or f"comparator refused: exit {run.returncode}")
    report = json.loads(run.stdout, object_pairs_hook=unique_keys)
    require(report["inputFileSha256"] == bundle_pin["sha256"], "paired bundle file pin mismatch")
    uncertainty = assess_comparison(plan, data, report, pricing_sha256=pricing["sha256"], links_sha256=links["sha256"])
    return {"schema": "item66-priced-shadow-uncertainty-v1", "fixtureOnly": True,
            "manifestSha256": manifest_sha256, "pricingSha256": pricing["sha256"],
            "decisionLinksSha256": links["sha256"], "ledgerSha256": ledger["sha256"],
            "bundleSha256": bundle_pin["sha256"], "comparator": report, "uncertainty": uncertainty}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("create", help="create fresh inputs and print their manifest pin").add_argument("directory", type=Path)
    read = commands.add_parser("replay", help="read a pinned fixture; stdout is empty on refusal")
    read.add_argument("directory", type=Path)
    read.add_argument("manifest_sha256")
    read.add_argument("scenario", choices=("genuine", "wrongRate", "missingUsage"))
    args = parser.parse_args()
    if args.command == "create":
        print(create_fixture(args.directory))
    else:
        print(json.dumps(replay(args.directory, args.manifest_sha256, args.scenario),
                         sort_keys=True, indent=2, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.SubprocessError) as error:
        print(error, file=sys.stderr)
        sys.exit(64)
