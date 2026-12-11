"""Count consecutive scheduled cutoffs in the pinned December 6-8 development audit."""

from datetime import datetime, timedelta, timezone
from hashlib import sha256
from itertools import groupby
import json
from pathlib import Path


ARCHIVE = Path(__file__).resolve().parents[1] / "data/lighter-free-depth-20261206-20261208"
START = datetime(2026, 12, 6, tzinfo=timezone.utc)
CADENCE = timedelta(minutes=5)


def pinned(name, digest):
    raw = (ARCHIVE / name).read_bytes()
    if sha256(raw).hexdigest() != digest:
        raise ValueError(f"{name}: unexpected SHA-256")
    return json.loads(raw)


def runs(flags):
    """Yield status, first slot and length; retain runs crossing hour/day boundaries."""
    start = 0
    for status, slots in groupby(flags):
        length = sum(1 for _ in slots)
        yield status, start, length
        start += length


def stamp(slot):
    return (START + (slot + 1) * CADENCE).strftime("%m-%d %H:%M")


def main():
    audit = pinned("clock-and-nonce-audit-v2.json",
                   "9155d10bcf29c94a338c91bceea9eb9e6e1f4ae06644414f94895f8bfac67c0f")
    independent = pinned("independent-full-book-cutoffs-v1.json",
                         "cd36d1e062c0f03fc2a493078884b8ceaf37a8c8730657a6a1074a183564dd04")
    if len(audit["hours"]) != 72 or len(independent) != 864:
        raise ValueError("Unexpected archive denominator")
    flags = []
    for index, hour in enumerate(audit["hours"]):
        source = START + timedelta(hours=index)
        if (hour["date"], hour["hour"], len(hour["decisions"])) != (str(source.date()), source.hour, 12):
            raise ValueError(f"Unexpected source hour: {source}")
        for row in hour["decisions"]:
            slot = len(flags)
            expected_ms = int(START.timestamp()) * 1000 + (slot + 1) * 300_000
            ms, reasons, hashes = independent[slot]
            passed = row["usableClockAndNonce"]
            if not (expected_ms == ms == row["timeMs"] and reasons == row["reasons"]
                    and passed is (not reasons) and len(hashes) == (2 if passed else 0)):
                raise ValueError(f"Cutoff disagreement at {stamp(slot)} UTC")
            flags.append(passed)

    hours = [all(flags[i:i + 12]) for i in range(0, len(flags), 12)]
    for day in range(3):
        first = day * 24
        slots = flags[first * 12:(first + 24) * 12]
        print((START + timedelta(days=day)).date())
        print("  passing per source hour:", [sum(slots[i:i + 12]) for i in range(0, 288, 12)])
        print("  passing cutoff run lengths within date:", [n for ok, _, n in runs(slots) if ok])
        print("  complete-hour run lengths within date:", [n for ok, _, n in runs(hours[first:first + 24]) if ok])
        print("  passing starts by span (1..25 whole hours, may cross midnight):", [
            sum(all(hours[i:i + n]) for i in range(first, min(first + 24, len(hours) - n + 1)))
            for n in range(1, 26)
        ])
    for ok, i, n in runs(flags):
        print("pass" if ok else "refused", n, stamp(i), "through", stamp(i + n - 1), "UTC")
    for duration in (24, 25):
        n = duration * 12
        for step in (1, 12):
            scores = [sum(flags[i:i + n]) for i in range(0, len(flags) - n + 1, step)]
            print(f"{duration}h, {step * 5}-minute starts: {scores.count(n)}/{len(scores)} pass;"
                  f" best {max(scores)}/{n}")


if __name__ == "__main__":
    main()
