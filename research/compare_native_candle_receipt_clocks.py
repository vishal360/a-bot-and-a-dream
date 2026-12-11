"""Compare observed publication/receipt differences in two pinned, failed BTC candle hours."""
from pathlib import Path
from hashlib import sha256
from statistics import median
import json

ROOT = Path(__file__).resolve().parents[1] / "data"
PINS = {
    "07": "ae09582f6a610e4650ac476fb8371ef2e6235bebca32dd742194a4cf4ea94828",
    "09": "8c32b47d352af43e79270c28c54933f97a7b9e8d00d7ac6f2d5040d78e9427aa",
}


def summarize(hour, pin):
    directory = ROOT / f"native-candle-hour-20261209-{hour}"
    raw = (directory / "capture.ndjson").read_bytes()
    if sha256(raw).hexdigest() != pin:
        raise ValueError("Unexpected capture bytes")
    for name in ("watch.json", "capture.ndjson.heartbeat.json"):
        receipt = json.loads((directory / name).read_bytes())
        if receipt["status"] != "failed" or receipt["sha256"] != pin:
            raise ValueError(f"Terminal pin or status differs in {name}")
    header, *rows, footer = map(json.loads, raw.splitlines())
    if footer["status"] != "failed" or footer["count"] != len(rows):
        raise ValueError("Failed observation inventory differs")
    start, last = header["startMs"], rows[-1]["receivedMs"]
    for window, left, right in (("first", start, start + 60_000), ("last", last - 59_999, last + 1)):
        for resolution in ("5m", "1h"):
            sample = [row for row in rows if left <= row["receivedMs"] < right
                      and row["frame"].get("type") == "update/candle"
                      and row["frame"]["channel"] == f"candle:1:{resolution}"]
            gaps = [row["receivedMs"] - row["frame"]["timestamp"] for row in sample]
            end = sample[-1]
            wall_elapsed = end["receivedMs"] - header["startedMs"]
            mono_elapsed = end["receivedMonoMs"] - header["startedMonoMs"]
            print(hour, window, resolution, len(sample), min(gaps), median(gaps),
                  max(gaps), round(wall_elapsed - mono_elapsed, 3), sep="\t")


if __name__ == "__main__":
    print("hour\twindow\tchannel\tn\tminMs\tmedianMs\tmaxMs\tlastWallMinusMonoElapsedMs")
    for hour, pin in PINS.items():
        summarize(hour, pin)
