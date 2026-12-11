"""Run the synthetic fixture tests and record the suite outcome."""
import asyncio
import sys
import unittest
import qualia


async def main():
    suite = unittest.defaultTestLoader.discover('algory-qualia-results/02-history', pattern='test_execution_fixture.py')
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    fixture_tests_passed = result.wasSuccessful()
    fixture_tests_run = result.testsRun
    receipt = await qualia.add_evidence('fixture_tests_passed', description='Whether the synthetic execution fixture test suite passed')
    print('Suite pass evidence:', receipt, flush=True)
    count_receipt = await qualia.add_evidence('fixture_tests_run', description='Number of synthetic execution fixture tests run')
    print('Suite count evidence:', count_receipt, flush=True)
    return fixture_tests_passed


if __name__ == '__main__':
    sys.exit(0 if asyncio.run(main()) else 1)
