"""Accounting controls for the frozen synthetic adjustment (no market paths required)."""
from copy import deepcopy
import json
import unittest

from item43_prior_adjustment import HERE, accounting


class PriorChoiceAccounting(unittest.TestCase):
    def setUp(self):
        self.plan = json.loads((HERE / "item43_prior_adjustment_plan.json").read_bytes())

    def test_exact_retry_has_no_alpha_cost(self):
        result = accounting(self.plan)
        self.assertEqual([e["addedChoices"] for e in result["byAdmission"]], [2, 0, 2])
        self.assertEqual((result["familyConfidenceBps"], result["campaignConfidenceBps"]), (9750, 9875))
        del self.plan["admissions"][1]
        self.assertEqual(accounting(self.plan)["campaignConfidenceBps"], 9875)

    def test_changed_allocation_is_not_an_exact_retry(self):
        self.plan["admissions"][1]["evaluation"]["configurations"][0]["allocationBps"] += 1
        with self.assertRaisesRegex(ValueError, "nonidentical retry"):
            accounting(self.plan)

    def test_forward_retry_link_is_refused(self):
        self.plan["admissions"][0:2] = self.plan["admissions"][0:2][::-1]
        with self.assertRaisesRegex(ValueError, "retry"):
            accounting(self.plan)

    def test_unlinked_execution_is_another_selection_opportunity(self):
        original = deepcopy(self.plan["admissions"][0])
        original["id"] = "second-screen"
        self.plan["admissions"].insert(2, original)
        result = accounting(self.plan)
        self.assertEqual(result["campaignCount"], 6)
        self.assertEqual(result["campaignConfidenceBps"], 9917)


if __name__ == "__main__":
    unittest.main()
