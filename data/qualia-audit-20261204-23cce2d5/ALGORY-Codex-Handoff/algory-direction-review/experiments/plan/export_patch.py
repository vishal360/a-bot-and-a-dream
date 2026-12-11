"""Export only the three reviewed textual changes from an isolated copy."""
from difflib import unified_diff
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FILES = ['scripts/critique-btc-plan.ts', 'tests/research-holdouts.test.ts', 'docs/BTC_PREREGISTRATION_DRAFT.md']

if __name__ == '__main__':
    changes = []
    for name in FILES:
        old = (ROOT / 'upstream' / name).read_text().splitlines(keepends=True)
        new = (ROOT / '.plan-scratch' / name).read_text().splitlines(keepends=True)
        changes.extend(unified_diff(old, new, 'a/' + name, 'b/' + name))
    (ROOT / 'plan-capacity.patch').write_text(''.join(changes))
