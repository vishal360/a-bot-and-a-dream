"""Export the verified Carbon 4 multi-file patch and check clean git apply."""
from difflib import unified_diff
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
PATCHED_FILES = [
    "scripts/critique-btc-plan.ts",
    "scripts/research-holdouts.ts",
    "src/research-holdouts.ts",
    "src/btc-input-snapshot.ts",
    "src/btc-trial-decision.ts",
    "src/btc-frozen-evaluation.ts",
    "tests/research-holdouts.test.ts",
    "tests/btc-trial-decision.test.ts",
]

OBSERVER_PINNED = {
    "package.json", "bun.lock", "scripts/accept-lighter.ts", "scripts/lighter-acceptance-clock.ts",
    "scripts/lighter-acceptance-evidence.ts", "scripts/lighter-acceptance-observation.ts",
    "scripts/lighter-acceptance-progress.ts", "src/path-safety.ts", "src/lighter.ts",
    "src/lighter-stream.ts", "src/lighter-book.ts", "src/lighter-stats.ts", "src/lighter-trades.ts",
    "src/lighter-evidence.ts", "src/lighter-acceptance.ts", "src/paper-math.ts", "src/store.ts", "src/domain.ts",
}


def main():
    assert not (OBSERVER_PINNED & set(PATCHED_FILES)), OBSERVER_PINNED & set(PATCHED_FILES)
    chunks = []
    for rel in PATCHED_FILES:
        old = (ROOT / "upstream" / rel).read_text().splitlines(keepends=True)
        new = (ROOT / ".carbon4-patch-clean" / rel).read_text().splitlines(keepends=True)
        diff = list(unified_diff(old, new, f"a/{rel}", f"b/{rel}"))
        assert diff, f"Expected diff in {rel}"
        chunks.extend(diff)
    patch_path = ROOT / "carbon4-critical-fixes.patch"
    patch_path.write_text("".join(chunks))
    subprocess.run(["git", "-C", str(ROOT / "upstream"), "apply", "--check", str(patch_path)], check=True)
    status = subprocess.check_output(["git", "-C", str(ROOT / "upstream"), "status", "--porcelain"], text=True).strip()
    assert status == "", status
    print(json.dumps({"patch": str(patch_path.name), "files": len(PATCHED_FILES), "observer_pins_untouched": True}, indent=2))


if __name__ == "__main__":
    main()
