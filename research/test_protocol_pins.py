"""Audit every research plan's protocol pins against current file bytes and the reviewed pin ledger."""
# Isolation: reads tracked research and src files only; the drift test builds its plan in a temporary directory.
import hashlib
import json
import re
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

RESEARCH = Path(__file__).resolve().parent
ROOT = RESEARCH.parent
SUPPLEMENT = RESEARCH / "stage_a_null_calibration_source_pins.json"
LEDGER = RESEARCH / "protocol_pin_ledger.json"
LEDGER_SCHEMA = "algory-protocol-pin-ledger-v1"
HEX64 = re.compile(r"[0-9a-f]{64}")

# Hash method per plan key, mirroring the module that verifies the plan:
# sourcePins  raw bytes      item43_after_cost_power.sha, item43_locked_replication.digest, item43_prior_adjustment.sha
# pins        CRLF -> LF     item43_bootstrap_sensitivity (item43_synthetic_power.source_pin)
# sourceLfPins CRLF -> LF    stage_a_null_calibration_plan.json (plan 01-07), repo-root relative keys
PIN_KEYS = {"sourcePins": "raw", "pins": "lf", "sourceLfPins": "lf"}
# workerSourceLfSha256 is a string pin of research/btc_trial_statistics.py, CRLF -> LF (item43_synthetic_power.source_pin).
WORKER_KEY, WORKER_SOURCE = "workerSourceLfSha256", "btc_trial_statistics.py"

# Plan-hash constant per study module: (constant name, hash method the module applies to its own plan file).
PLAN_CONSTANTS = {
    "item43_after_cost_power.py": ("PLAN_SHA", "raw"),
    "item43_bootstrap_sensitivity.py": ("PLAN_PIN", "lf"),
    "item43_campaign_null.py": ("PLAN_PIN", "raw"),
    "item43_locked_replication.py": ("PLAN_SHA", "raw"),
    "item43_prior_adjustment.py": ("PLAN", "raw"),
    "item43_selection_null.py": ("PLAN_PIN", "raw"),
    "item43_synthetic_power.py": ("PLAN_PIN", "lf"),
}
CONSTANT = re.compile(r'^(PLAN(?:_SHA|_PIN)?) = "([0-9a-f]{64})"$', re.M)
KNOWN_PINNED_PLANS = {"item43_after_cost_power_plan.json", "item43_bootstrap_sensitivity_plan.json",
                      "item43_locked_replication_plan.json", "item43_prior_adjustment_plan.json", "item43_synthetic_power_plan.json"}


def digest(path, method):
    raw = path.read_bytes()
    return hashlib.sha256(raw.replace(b"\r\n", b"\n") if method == "lf" else raw).hexdigest()


def dependency_path(repo_root, name):
    """A key containing "/" is relative to the repository root; otherwise it is relative to research/."""
    parts = Path(name).parts
    if Path(name).is_absolute() or ".." in parts or "\\" in name:
        raise ValueError(f"Pin key is not a contained relative path: {name}")
    return repo_root / name if "/" in name else repo_root / "research" / name


def plan_pins(plan):
    """Yield (dependency, pinned sha256, hash method) for every protocol pin in a plan; malformed pins raise."""
    if not isinstance(plan, dict):
        raise ValueError("Plan is not a JSON object")
    for key, method in PIN_KEYS.items():
        if key not in plan:
            continue
        pins = plan[key]
        if not isinstance(pins, dict) or not pins:
            raise ValueError(f"{key} is not a non-empty object")
        for name, pinned in pins.items():
            if not isinstance(pinned, str) or not HEX64.fullmatch(pinned):
                raise ValueError(f"{key}[{name}] is not a sha256")
            yield name, pinned, method
    if WORKER_KEY in plan:
        pinned = plan[WORKER_KEY]
        if not isinstance(pinned, str) or not HEX64.fullmatch(pinned):
            raise ValueError(f"{WORKER_KEY} is not a sha256")
        yield WORKER_SOURCE, pinned, "lf"


def ledger_index(ledger):
    """Map (plan, dependency, pinnedSha256) to the reviewed currentSha256; a malformed ledger raises."""
    if not isinstance(ledger, dict) or ledger.get("schema") != LEDGER_SCHEMA or not isinstance(ledger.get("entries"), list):
        raise ValueError("Ledger schema differs")
    index = {}
    for entry in ledger["entries"]:
        fields = ("id", "recordedAt", "plan", "dependency", "pinnedSha256", "currentSha256", "status", "classification",
                  "rationale", "consequence", "decidedBy")
        if not isinstance(entry, dict) or any(not entry.get(field) for field in fields):
            raise ValueError(f"Ledger entry is incomplete: {entry!r}")
        if not HEX64.fullmatch(entry["pinnedSha256"]) or not HEX64.fullmatch(entry["currentSha256"]):
            raise ValueError(f"Ledger entry hashes are not sha256: {entry['id']}")
        key = (entry["plan"], entry["dependency"], entry["pinnedSha256"])
        if key in index:
            raise ValueError(f"Duplicate ledger entry: {entry['id']}")
        index[key] = entry["currentSha256"]
    return index


def audit(plan_paths, ledger, repo_root):
    """Return one failure string per pin that is neither current nor covered by a ledger entry for the current bytes."""
    repo_root = Path(repo_root).resolve()
    entries = ledger_index(ledger)
    failures = []
    for plan_path in plan_paths:
        plan_path = Path(plan_path).resolve()
        plan_name = plan_path.relative_to(repo_root).as_posix()
        try:
            pins = list(plan_pins(json.loads(plan_path.read_bytes())))
        except ValueError as error:
            failures.append(f"{plan_name}: malformed plan pins ({error})")
            continue
        for name, pinned, method in pins:
            try:
                path = dependency_path(repo_root, name)
                current = digest(path, method)
            except (OSError, ValueError) as error:
                failures.append(f"{plan_name}: pinned dependency {name} is unreadable ({error})")
                continue
            if current == pinned:
                continue
            reviewed = entries.get((plan_name, name, pinned))
            if reviewed is None:
                failures.append(f"{plan_name}: unledgered pin drift for {name} (pinned {pinned}, current {current})")
            elif reviewed != current:
                failures.append(f"{plan_name}: {name} moved again after its ledger entry (ledger {reviewed}, current {current})")
    return failures


def load_ledger():
    return json.loads(LEDGER.read_bytes())


class ProtocolPinTests(unittest.TestCase):
    def test_every_plan_pin_is_current_or_ledgered(self):
        plans = sorted(RESEARCH.glob("*_plan.json")) + [SUPPLEMENT]
        pinned = {path.name for path in plans if list(plan_pins(json.loads(path.read_bytes())))}
        self.assertLessEqual(KNOWN_PINNED_PLANS | {SUPPLEMENT.name}, pinned)
        self.assertEqual(audit(plans, load_ledger(), ROOT), [])

    def test_supplemental_pin_drift_is_reported(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            copy = root / SUPPLEMENT.relative_to(ROOT)
            copy.parent.mkdir()
            supplement = json.loads(SUPPLEMENT.read_bytes())
            for name in supplement["sourceLfPins"]:
                source = dependency_path(ROOT, name)
                target = root / source.relative_to(ROOT)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(source.read_bytes())
            harness = "scripts/stage-a-null-calibration.ts"
            supplement["sourceLfPins"][harness] = "0" * 64
            copy.write_bytes(json.dumps(supplement).encode())
            failures = audit([copy], load_ledger(), root)
            self.assertEqual(len(failures), 1)
            self.assertIn(f"unledgered pin drift for {harness}", failures[0])

    def test_ledger_entries_are_still_accurate(self):
        entries = load_ledger()["entries"]
        self.assertTrue(entries)
        for entry in entries:
            with self.subTest(entry=entry["id"]):
                plan = json.loads((ROOT / entry["plan"]).read_bytes())
                matches = [(pinned, method) for name, pinned, method in plan_pins(plan) if name == entry["dependency"]]
                self.assertEqual(len(matches), 1)
                pinned, method = matches[0]
                self.assertEqual(entry["pinnedSha256"], pinned)
                current = digest(dependency_path(ROOT, entry["dependency"]), method)
                self.assertEqual(entry["currentSha256"], current, "dependency moved after its ledger entry")
                self.assertNotEqual(pinned, current, "ledger entry is obsolete: the pin is current")

    def test_unledgered_drift_is_reported(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "research").mkdir()
            (root / "src").mkdir()
            (root / "research" / "engine.py").write_bytes(b"VALUE = 2\n")
            (root / "src" / "rule.ts").write_bytes(b"export const rule = 1;\r\n")
            old = hashlib.sha256(b"VALUE = 1\n").hexdigest()
            new = hashlib.sha256(b"VALUE = 2\n").hexdigest()
            plan = root / "research" / "drift_plan.json"
            plan.write_text(json.dumps({"sourcePins": {"engine.py": old},
                                        "sourceLfPins": {"src/rule.ts": hashlib.sha256(b"export const rule = 1;\n").hexdigest()}}))
            empty = {"schema": LEDGER_SCHEMA, "entries": []}
            failures = audit([plan], empty, root)
            self.assertEqual(len(failures), 1)
            self.assertRegex(failures[0], r"unledgered pin drift for engine\.py")
            entry = {"id": "drift", "recordedAt": "2026-12-12", "plan": "research/drift_plan.json", "dependency": "engine.py",
                     "pinnedSha256": old, "currentSha256": new, "status": "closed-study-engine-moved", "classification": "test",
                     "rationale": ["test"], "consequence": "test", "decidedBy": "test"}
            self.assertEqual(audit([plan], {"schema": LEDGER_SCHEMA, "entries": [entry]}, root), [])
            (root / "research" / "engine.py").write_bytes(b"VALUE = 3\n")
            self.assertRegex(audit([plan], {"schema": LEDGER_SCHEMA, "entries": [entry]}, root)[0], r"engine\.py moved again")
            (root / "research" / "engine.py").unlink()
            self.assertRegex(audit([plan], empty, root)[0], r"engine\.py is unreadable")
            with self.assertRaisesRegex(ValueError, "schema differs"):
                audit([plan], {"schema": "other", "entries": []}, root)

    def test_plan_sha_constants_match_plan_bytes(self):
        found = {}
        for module in sorted(RESEARCH.glob("item43_*.py")):
            for name, value in CONSTANT.findall(module.read_bytes().decode("utf-8").replace("\r\n", "\n")):
                found.setdefault(module.name, []).append((name, value))
        self.assertEqual(set(found), set(PLAN_CONSTANTS), "every item43 plan-hash constant needs a PLAN_CONSTANTS row")
        for module, constants in found.items():
            with self.subTest(module=module):
                name, method = PLAN_CONSTANTS[module]
                self.assertEqual([constant for constant, _ in constants], [name])
                plan = RESEARCH / module.replace(".py", "_plan.json")
                self.assertEqual(digest(plan, method), constants[0][1])

    def test_item43_entry_is_explicit(self):
        entries = [entry for entry in load_ledger()["entries"]
                   if entry["plan"] == "research/item43_locked_replication_plan.json" and entry["dependency"] == "src/btc-stage-a.ts"]
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["status"], "closed-study-engine-moved")
        self.assertEqual(entries[0]["pinnedSha256"], "c910493d05f88dcf367d7fe6a9381ce7f24b13f6d839e893fb3ea1e70137d799")


if __name__ == "__main__":
    unittest.main()
