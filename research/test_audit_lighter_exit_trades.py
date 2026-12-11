from datetime import datetime
from decimal import Decimal
import gzip
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from audit_lighter_exit_trades import (collect, diagnose_case, elapsed_ms, local_day, load_native, match_sample,
                                      plan_cases, source_url)
from audit_lighter_exit_nonces import compare
from collect_lighter_free_depth import bind_file
from verify_lighter_book_state_parity import Event, replay
from verify_lighter_exit_reconstructed_depth import reconstruct
from verify_lighter_recovery_matrix import DELAY_NS, exit_cutoff_keys, gap_witnesses, select_witnesses
from verify_lighter_week_recovery import outcome

try:
    import duckdb
except ImportError:
    duckdb = None


DATE = '2026-12-01'
AT = '2026-12-01T09:10:00+00:00'
US = elapsed_ms(datetime.fromisoformat(AT)) * 1000
CASE = {'exitUtc': AT, 'exitMs': US // 1000, 'neighborReceiptOffsetsNs': [-1_000_001, 1_000_001]}


class ExitTradeActivityTests(unittest.TestCase):
    @unittest.skipUnless(duckdb, 'DuckDB is required for Parquet readback')
    def test_legacy_null_market_index_is_explicit_and_cannot_admit_a_conflicting_index(self):
        with TemporaryDirectory() as scratch, duckdb.connect(':memory:') as db:
            db.execute("""CREATE TABLE trade AS SELECT 1::BIGINT AS id, ?::BIGINT AS timestamp,
                ?::BIGINT AS transaction_time, 100::BIGINT AS price, 1::BIGINT AS size, 'trade' AS trade_type,
                1::SMALLINT AS market_id, NULL::BIGINT AS public_market_index, true AS is_maker_ask""", [US // 1000, US])
            legacy = Path(scratch) / 'legacy.parquet'
            db.execute('COPY trade TO ? (FORMAT PARQUET)', [str(legacy)])
            with self.assertRaisesRegex(ValueError, 'invalid market'):
                load_native(db, legacy, DATE)
            self.assertEqual(load_native(db, legacy, DATE, expected_public_market_index=None)['rows'], 1)
            db.execute('UPDATE trade SET public_market_index=2')
            wrong = Path(scratch) / 'wrong.parquet'
            db.execute('COPY trade TO ? (FORMAT PARQUET)', [str(wrong)])
            with self.assertRaisesRegex(ValueError, 'invalid market'):
                load_native(db, wrong, DATE, expected_public_market_index=None)

    def test_clock_failure_and_native_sequence_failure_are_distinct(self):
        start = (US * 1000) // 3_600_000_000_000 * 3_600_000_000_000
        end = start + 5_000_000_000
        row = lambda delay, publication, kind, previous, final: (
            start + delay * 1_000_000, start // 1_000_000 + publication, kind, previous, final)
        source = [row(1, 0, 'snapshot', None, 1), row(3000, 1000, 'update', 1, 2), row(4800, 4700, 'update', 2, 3)]
        continued = compare(source, start, end)
        self.assertIsNone(continued['strictRootAtReference'])
        self.assertEqual(continued['ageViolationsBeforeExit'], 1)
        self.assertTrue(continued['freshLastEventOnObservedNativeChain'])
        source[-1] = row(4800, 4700, 'update', 8, 9)
        interrupted = compare(source, start, end)
        self.assertFalse(interrupted['freshLastEventOnObservedNativeChain'])
        self.assertEqual(interrupted['sequenceBreaksOnPreviouslyRootedChain'], 1)

    def test_diagnostic_depth_stays_separate_from_strict_replay_and_revokes_on_bad_nonce(self):
        start = US * 1000
        ms = start // 1_000_000
        levels = {(side, Decimal(price)): Decimal(3) for side, ladder in [('bid', range(95, 100)), ('ask', range(101, 106))] for price in ladder}
        priced = {('bid', Decimal(99)): Decimal(4)}
        first = Event(start + 1_000_000, ms, 'snapshot', None, 1, levels)
        aged = Event(start + 3_000_000_000, ms + 1000, 'update', 1, 2, priced)
        fresh = Event(start + 4_000_000_000, ms + 3990, 'update', 2, 3, {})
        events = [first, aged, fresh]
        strict, _ = replay(events, {3}, start, start + 5_000_000_000)
        self.assertEqual(strict, {})
        rebuilt = reconstruct(events, {2, 3}, start, start + 5_000_000_000)
        self.assertEqual(set(rebuilt), {3})
        self.assertEqual(rebuilt[3][2][0][0], (Decimal(99), Decimal(4)))
        broken = Event(fresh.receipt_ns, fresh.publication_ms, 'update', 8, 9, {})
        self.assertEqual(reconstruct([first, aged, broken], {9}, start, start + 5_000_000_000), {})

    def test_exact_exit_receipts_exclude_future_references_and_the_deadline(self):
        cutoff = US * 1000
        ms = cutoff // 1_000_000
        rows = [(cutoff - 1_000_000, ms - 1, 'update', 1, 2), (cutoff, ms, 'update', 2, 3),
                (cutoff + DELAY_NS, ms + 1, 'update', 3, 4), (cutoff + 2_500_000_000, ms + 2000, 'update', 4, 5)]
        reference, delayed = exit_cutoff_keys(rows, cutoff)
        self.assertEqual(reference, (cutoff - 1_000_000, ms - 1, 2))
        self.assertEqual(delayed, [(cutoff + DELAY_NS, ms + 1, 4)])
        self.assertIsNone(exit_cutoff_keys([(cutoff - 1_000_000, ms, 'update', 1, 2)], cutoff)[0])
        # A matching nonce at a different receipt cannot satisfy this fixed leg.
        states = {(cutoff + DELAY_NS - 1, ms + 1, 4): (cutoff + DELAY_NS - 1, ms + 1, ())}
        self.assertEqual(select_witnesses(states, reference, delayed, cutoff), {'reference': None, 'delayedQuote': None})

    def test_independent_activity_during_a_provider_gap_excludes_both_boundaries(self):
        start = US * 1000
        stop = start + 3_000_000_000
        alternate = [Event(start, 1, 'update', 7, 8, {}), Event(stop, 2, 'snapshot', None, 9, {})]
        independent = {1: (start, 1, ()), 2: (start + 1, 1, ()), 3: (stop, 2, ())}
        gap, = gap_witnesses(alternate, independent)
        self.assertEqual(gap['independentStrictStatesInside'], 1)
        self.assertEqual(gap['firstIndependentStrictReceiptNs'], str(start + 1))

    def test_two_reconstructed_endpoints_cannot_prove_freshness_across_a_gap_or_root_change(self):
        left, right = (1, 1, 1), (2, 2, 2)
        states = {left: (1, 1, ()), right: (2, 2, ())}
        roots = {left: (0, 1), right: (0, 1)}
        candidate = {'endpoints': [left, right], 'largestGapNs': 1_500_000_000, 'invalidInteriorPublicationClocks': 0,
                     'decision': {'timeMs': 2, 'reasons': ['anchor:unrooted']}}
        self.assertTrue(outcome(candidate, states, roots)['freshSameRootThroughoutLookback'])
        self.assertFalse(outcome({**candidate, 'largestGapNs': 1_500_000_001}, states, roots)['freshSameRootThroughoutLookback'])
        self.assertFalse(outcome({**candidate, 'invalidInteriorPublicationClocks': 1}, states, roots)['freshSameRootThroughoutLookback'])
        split = outcome(candidate, states, {**roots, right: (2, 2)})
        self.assertTrue(split['bothEndpointsReconstructed'])
        self.assertFalse(split['sameObservedSnapshot'])

    def test_pinned_exit_plan_rejects_timestamp_substitution_and_duplicate_exits(self):
        with TemporaryDirectory() as scratch:
            path = Path(scratch) / 'diagnostic.json'
            row = {'exitUtc': AT, 'sourceSha256': 'ab' * 32,
                   'lastEventBefore': {'offsetNs': -1_000_001}, 'firstEventAtOrAfter': {'offsetNs': 1_000_001}}
            diag = {'exits': [row], 'developmentOnly': True, 'modeledFillsAdded': 0,
                    'iocReportSha256': 'cd' * 32, 'missingReferenceExitCount': 1}
            pin = bind_file(path, diag)
            case, = plan_cases(path, pin)['cases']
            self.assertEqual(case['exitMs'], US // 1000)
            with self.assertRaises(ValueError):
                plan_cases(path, '0' * 64)
            dup = path.with_name('duplicate.json')
            duppin = bind_file(dup, {**diag, 'exits': [row, row], 'missingReferenceExitCount': 2})
            with self.assertRaisesRegex(ValueError, 'Duplicate'):
                plan_cases(dup, duppin)

    def test_collection_resumes_from_pinned_bytes_and_refuses_truncation(self):
        class Download(BytesIO):
            status = 200
            url = source_url(DATE)

        with TemporaryDirectory() as scratch:
            root = Path(scratch).resolve()
            body = b'PAR1samplePAR1'
            count = 0

            def fetch(request, timeout):
                nonlocal count
                count += 1
                self.assertEqual(request.full_url, source_url(DATE))
                reply = Download(body)
                reply.headers = {'Content-Length': str(len(body)), 'ETag': 'object'}
                return reply

            plan = {'cases': [{'date': DATE}]}
            first = collect(root, plan, fetch)
            self.assertEqual(collect(root, plan, fetch), first)
            self.assertEqual(count, 1)
            self.assertEqual(local_day(root, DATE)['sha256'], sha256(body).hexdigest())
            (root / DATE / 'trades.parquet').write_bytes(body[:5])
            with self.assertRaisesRegex(ValueError, 'Parquet'):
                local_day(root, DATE)

    @unittest.skipUnless(duckdb, 'DuckDB is required for Parquet and CSV readback')
    def test_trade_clocks_aggressor_and_strict_receipt_cutoff_remain_separate(self):
        with TemporaryDirectory() as scratch, duckdb.connect(':memory:') as db:
            directory = Path(scratch).resolve()
            db.execute('''CREATE TABLE fixture (id BIGINT, timestamp BIGINT, transaction_time BIGINT, price BIGINT,
                size BIGINT, trade_type VARCHAR, market_id SMALLINT, public_market_index BIGINT, is_maker_ask BOOLEAN)''')
            values = [(1, -20000, True, 'trade'), (2, -5000, False, 'trade'), (3, -10000, True, 'trade'),
                      (4, -15000, False, 'trade'), (5, 2500000, True, 'trade'), (6, 0, True, 'liquidation')]
            for trade_id, offset, maker_ask, kind in values:
                db.execute('INSERT INTO fixture VALUES (?,?,?,?,?,?,?,?,?)',
                           [trade_id, (US + offset) // 1000 - 1, US + offset, 1001, 123, kind, 1, 1, maker_ask])
            file = directory / 'trades.parquet'
            db.execute('COPY fixture TO ? (FORMAT PARQUET)', [str(file)])
            self.assertEqual(load_native(db, file, DATE)['rows'], 6)
            observed = diagnose_case(db, {'date': DATE, **CASE})
            self.assertEqual(observed['nearExit']['nativeTrades'], 5)
            self.assertEqual(observed['afterCutoffToIocDeadline']['nativeTrades'], 1)
            sample = directory / 'source.csv.gz'
            csv = 'exchange,symbol,timestamp,local_timestamp,id,side,price,amount\n'
            for index, offset, arrival, side in [(1, -20000, -1, 'buy'), (2, -5000, 0, 'sell'), (4, -15000, -2, 'buy')]:
                csv += f'lighter,1,{US+offset-1000},{US+arrival},{index},{side},100.1,0.00123\n'
            body = gzip.compress(csv.encode(), mtime=0)
            sample.write_bytes(body)
            receipt = {'bytes': len(body), 'sha256': sha256(body).hexdigest()}
            pair = match_sample(db, sample, receipt, DATE, [CASE])
            self.assertEqual(pair['matchedById'], 3)
            self.assertEqual(pair['matchedAggressor'], 2)
            self.assertEqual(pair['matchedVenueClock'], 3)
            self.assertEqual(pair['matchedTransactionClock'], 0)
            self.assertEqual(pair['cutoffs'][0]['corroboratedAndReceivedBefore'], 1)
            self.assertEqual(pair['cutoffs'][0]['corroboratedButReceivedAtOrAfter'], 1)
            self.assertEqual(pair['cutoffs'][0]['unmatchedOrInconsistent'], 2)
            sample.write_bytes(body[:-1])
            with self.assertRaisesRegex(ValueError, 'sample file or size'):
                match_sample(db, sample, receipt, DATE, [CASE])
            db.execute('INSERT INTO fixture SELECT * FROM fixture WHERE id=1')
            bad = directory / 'duplicate.parquet'
            db.execute('COPY fixture TO ? (FORMAT PARQUET)', [str(bad)])
            with self.assertRaisesRegex(ValueError, 'duplicate IDs'):
                load_native(db, bad, DATE)
