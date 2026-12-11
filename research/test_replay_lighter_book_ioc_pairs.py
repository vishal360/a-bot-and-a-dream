from fractions import Fraction
from unittest import TestCase

from lighter_book_ioc_quote_projection import clock_selection
from replay_lighter_book_ioc_pairs import HOLD_MS, REQUESTED_ATOMS, continuous, outcome, reserve, totals
from verify_lighter_book_state_parity import MILLISECOND_NS
from verify_lighter_depth_range import HOUR

FROM_MS = 1795910400000
BOUNDS = (FROM_MS, FROM_MS + 72 * HOUR // MILLISECOND_NS)


def point(t, offset_ms, nonce, *, root=1, hour=None, publication=None, digest=None, size="0.10000"):
    return {"hourStartMs": FROM_MS if hour is None else hour, "receiptNs": str((t + offset_ms) * MILLISECOND_NS),
            "publicationMs": t + offset_ms if publication is None else publication, "nativeNonce": nonce,
            "root": root, "fullBookSha256": digest,
            "bids": [[str(99 - i), size] for i in range(5)], "asks": [[str(100 + i), size] for i in range(5)]}


class BookIocPairTest(TestCase):
    def test_nonoverlap_is_fixed_by_the_signal_and_reserves_the_exit_bar(self):
        t = FROM_MS + 300_000
        rows = [{"timeMs": t + step, "priceOpportunity": True, "bookOpportunity": feature}
                for step, feature in ((0, False), (HOLD_MS, True), (HOLD_MS + 300_000, True), (2 * HOLD_MS, None))]
        price, book = reserve(rows, "price"), reserve(rows, "book-filter")
        self.assertEqual(price["overlapSkippedMs"], [t + HOLD_MS])
        self.assertEqual([slot["entryMs"] for slot in price["slots"]], [t, t + HOLD_MS + 300_000])
        self.assertEqual([slot["entryMs"] for slot in book["slots"]], [t + HOLD_MS])
        self.assertEqual(price["signalsOnCommonInputs"], 3)

    def test_post_decision_publication_and_exclusive_deadline(self):
        t = FROM_MS + 300_000
        start = FROM_MS * MILLISECOND_NS
        frame_times = [t - 500, t, t + 700, t + 799, t + 1500, t + 2500]
        published = [t - 600, t, t, t + 750, t + 1200, t + 1750]
        frames = [(r * MILLISECOND_NS, p, "snapshot" if i == 0 else "update", 100 + i - 1, 100 + i)
                  for i, (r, p) in enumerate(zip(frame_times, published, strict=True))]
        refs, exe, head, _ = clock_selection(frames, start, [t], [t])
        self.assertEqual(refs[str(t)][2], 100)
        self.assertEqual(exe[f"{t}/300"][2], 103)
        self.assertEqual(exe[f"{t}/700"][2], 103)
        self.assertEqual(exe[f"{t}/1500"][2], 104)
        self.assertIsNone(head)
        # An event exactly on the expiry boundary cannot be selected.
        before_delay = ((t + 1450) * MILLISECOND_NS, *frames[4][1:])
        _, none, _, _ = clock_selection(frames[:4] + [before_delay, frames[-1]], start, [t], [t])
        self.assertIsNone(none[f"{t}/1500"])

    def test_hand_off_requires_identical_full_state_counters_and_bounded_time(self):
        boundary = FROM_MS + HOUR // MILLISECOND_NS
        start = point(boundary, -1000, 4)
        tail = point(boundary, -1, 5, digest="a" * 64)
        head = point(boundary, 0, 5, digest="a" * 64, hour=boundary, publication=tail["publicationMs"])
        finish = point(boundary, 700, 6, hour=boundary)
        hours = {FROM_MS: {"tail": tail}, boundary: {"openingCheckpoint": head}}
        self.assertTrue(continuous(start, finish, hours))
        for tamper in ({"fullBookSha256": "b" * 64}, {"nativeNonce": 6}, {"publicationMs": boundary}):
            self.assertFalse(continuous(start, finish, {**hours, boundary: {"openingCheckpoint": {**head, **tamper}}}))
        self.assertFalse(continuous(start, {**finish, "root": 2}, hours))

    def test_partial_entry_exits_only_actual_amount_and_missing_exit_is_unknown(self):
        t = FROM_MS + 300_000
        slot = {"entryMs": t, "exitMs": t + HOLD_MS}
        end = slot["exitMs"]
        ref_a, ref_b = point(t, -1, 8), point(end, -1, 12)
        buy = point(t, 700, 9, size="0.00100")
        # All five asks are inside the matching band.
        buy["asks"] = [[f"100.{i}", "0.00100"] for i in range(5)]
        sell = point(end, 700, 13)
        opens = {t: Fraction(100), end: Fraction(100)}
        hours = {FROM_MS: {"references": {str(t): ref_a, str(end): ref_b}, "executions": {f"{t}/700": buy, f"{end}/700": sell}}}
        pair = outcome(slot, 700, hours, opens, BOUNDS)
        self.assertEqual((pair["entry"]["status"], pair["exit"]["requestedAtoms"], pair["modeledRemainingAtoms"]), ("partial", 500, 0))
        self.assertFalse(pair["bothFullSize"])
        hours[FROM_MS]["executions"].pop(f"{end}/700")
        missed = outcome(slot, 700, hours, opens, BOUNDS)
        self.assertEqual((missed["modeledRemainingAtoms"], missed["unverifiedExitAtoms"]), (None, 500))
        self.assertEqual(totals([missed])["unknownExitsAfterFill"], 1)
        self.assertEqual(pair["entry"]["requestedAtoms"], REQUESTED_ATOMS)

    def test_individually_observable_legs_cannot_hide_a_gap_while_holding(self):
        t = FROM_MS + 300_000
        end = t + HOLD_MS
        hours = {FROM_MS: {
            "references": {str(t): point(t, -1, 11), str(end): point(end, -1, 18, root=2)},
            "executions": {f"{t}/700": point(t, 700, 12), f"{end}/700": point(end, 700, 19, root=2)},
        }}
        pair = outcome({"entryMs": t, "exitMs": end}, 700, hours, {t: Fraction(100), end: Fraction(100)}, BOUNDS)
        self.assertTrue(pair["bothFullSize"])
        self.assertEqual(pair["modeledRemainingAtoms"], 0)
        self.assertFalse(pair["holdingPathProven"])
        self.assertFalse(any(pair["continuousFullSizeWithinBps"].values()))
