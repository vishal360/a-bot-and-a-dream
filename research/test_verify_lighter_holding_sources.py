from decimal import Decimal
from unittest import TestCase

from verify_lighter_book_state_parity import MILLISECOND_NS, book_digest
from verify_lighter_holding_sources import BOUNDARY, DELAY_NS, ENTRY, boundary_comparison, clock_metrics, reconcile


class HoldingSourcesTests(TestCase):
    def test_boundary_requires_full_depth_equality_in_addition_to_header_and_clock(self):
        tail = (BOUNDARY - 100_000_000, BOUNDARY//MILLISECOND_NS - 200, 27)
        head = (BOUNDARY, tail[1], 27)
        good = {tail: 'a', head: 'a'}
        self.assertTrue(boundary_comparison(tail, head, good)['diagnosticBoundaryMatches'])
        altered = boundary_comparison(tail, head, {**good, head: 'b'})
        self.assertTrue(altered['samePublicationAndNonce'])
        self.assertFalse(altered['sameFullDepth'])
        self.assertFalse(altered['diagnosticBoundaryMatches'])
        late = (BOUNDARY + 1, head[1], head[2])
        self.assertFalse(boundary_comparison(tail, late, {tail: 'a', late: 'a'})['diagnosticBoundaryMatches'])

    def test_holding_clock_faults_survive_good_endpoints_and_unchanged_boundary(self):
        floor = 2_000_000_000_000_000_000
        rows = [(floor, floor//MILLISECOND_NS), (floor+2_000_000_000, floor//MILLISECOND_NS),
                (floor+2_001_000_000, floor//MILLISECOND_NS+2001)]
        report = clock_metrics(rows, floor, floor+2_001_000_000)
        self.assertEqual(report['receiptGapsOverLimit'], 1)
        self.assertEqual(report['publicationClocksOutsideTolerance'], 1)
        self.assertEqual(report['observations'], 3)
        self.assertEqual(report['maximumPublicationAgeNs'], 2_000_000_000)

    def test_identical_depth_does_not_prove_same_timing_on_the_independent_source(self):
        book = (((Decimal('100'), Decimal('0.5')),), ((Decimal('101'), Decimal('1.5')),))
        cutoff_ms = ENTRY//MILLISECOND_NS
        left = (ENTRY+DELAY_NS, cutoff_ms+1, 4)
        too_early = (ENTRY+DELAY_NS-1, cutoff_ms+1, 4)
        later = (ENTRY+DELAY_NS+1, cutoff_ms+1, 4)
        quote = {'nonce': 4, 'topFiveSha256': book_digest(book)}
        def states(*keys):
            return {key: (key[0], key[1], book) for key in keys}

        report, verify = reconcile(states(left), states(too_early))
        self.assertEqual(report, {'sharedEndingNonces': 1, 'exactTopFive': 1, 'differentTopFive': 0})
        self.assertTrue(verify(quote, ENTRY, 'delayedQuote')['exactStateOnIndependentTape'])
        self.assertFalse(verify(quote, ENTRY, 'delayedQuote')['exactStateInIndependentTimingWindow'])
        _, verify = reconcile(states(left), states(too_early, later))
        self.assertTrue(verify(quote, ENTRY, 'delayedQuote')['exactStateInIndependentTimingWindow'])
        self.assertFalse(verify({**quote, 'nonce': 8}, ENTRY, 'delayedQuote')['exactStateOnIndependentTape'])
