from decimal import Decimal
from fractions import Fraction
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from btc_book_opportunity import CLOSES, STEP_MS
from collect_lighter_free_depth import bind_file, download_url
from replay_lighter_depth_opportunities import endpoints, hour_projection, project_decisions, summary
from verify_lighter_book_state_parity import MILLISECOND_NS
from verify_lighter_depth_range import LOOKBACK


class ArchivedBookOpportunityTest(TestCase):
    def test_endpoints_bind_strictly_prior_native_events(self):
        t = 20 * STEP_MS
        anchor = t * MILLISECOND_NS - LOOKBACK
        end = t * MILLISECOND_NS
        event = {"receivedNs": str(anchor - 1), "publicationNs": str(anchor - MILLISECOND_NS), "nativeNonce": 5, "snapshotRoot": 1}
        later = {"receivedNs": str(end - 1), "publicationNs": str(end - MILLISECOND_NS), "nativeNonce": 6, "snapshotRoot": 1}
        draft = {"timeMs": t, "usableClockAndNonce": True, "reasons": [], "endpoints": [event, later]}
        self.assertEqual(endpoints(draft), ((anchor - 1, anchor // MILLISECOND_NS - 1, 5), (end - 1, t - 1, 6)))
        with self.assertRaisesRegex(ValueError, "prior"):
            endpoints({**draft, "endpoints": [{**event, "receivedNs": str(anchor)}, later]})
        with self.assertRaisesRegex(ValueError, "roots"):
            endpoints({**draft, "endpoints": [event, {**later, "snapshotRoot": 2}]})

    def test_preserves_price_only_count_when_full_depth_replay_refuses_endpoint(self):
        t = 20 * STEP_MS
        last = t - STEP_MS - 1
        closes = {last - i * STEP_MS: Fraction(100) for i in range(CLOSES)}
        closes[last] = Fraction(101)
        decisions = [({"timeMs": t, "reasons": []}, ((11, 1, 5), (22, 2, 6)))]
        before = ([(Decimal(99), Decimal(1))], [(Decimal(101), Decimal(3))])
        after = ([(Decimal(99), Decimal(3))], [(Decimal(101), Decimal(1))])
        states = {(11, 1, 5): (11, 1, before), (22, 2, 6): (22, 2, after)}
        self.assertEqual(summary(project_decisions(decisions, states, closes))["bookFilteredOpportunities"], 1)
        states.pop((22, 2, 6))
        result = summary(project_decisions(decisions, states, closes))
        self.assertEqual((result["priceOpportunitiesWithoutFullBook"], result["bookFilteredOpportunities"],
                          result["rawDepthRefusals"]), (1, 0, 1))

    def test_hour_checkpoint_is_reused_and_refuses_modified_results(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch).resolve()
            archive = root / "2026-11-29T00"
            checkpoints = root / "checkpoints"
            archive.mkdir()
            checkpoints.mkdir()
            source = {"date": "2026-11-29", "hour": 0, "market": 1, "status": "unavailable", "reason": "archive-http-404",
                      "url": download_url("2026-11-29", 0)}
            bind_file(archive / "receipt.json", source)
            start = 1795910400000
            clock = {"date": source["date"], "hour": 0, "state": "unavailable", "decisions": [
                {"timeMs": start + i * STEP_MS, "usableClockAndNonce": False, "reasons": ["archive-http-404"]} for i in range(1, 13)
            ]}
            task = root, clock, source, {}, checkpoints, "fixed-plan"
            with patch.dict(sys.modules, {"duckdb": object()}):
                first = hour_projection(task)
                self.assertEqual(hour_projection(task), first)
                path = checkpoints / "2026-11-29T00.json"
                wrapper = json.loads(path.read_bytes())
                wrapper["result"]["decisions"][0]["bookOpportunity"] = True
                path.write_text(json.dumps(wrapper), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "checkpoint differs"):
                    hour_projection(task)
