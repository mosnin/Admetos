import unittest
from rehearse import starter, restore_trial, load_trial


class Installation(unittest.TestCase):
    def test_restore_and_remove(self):
        restore_trial(starter())

    def test_direct_baseline(self):
        proof = starter()
        for factor in (1,3,10):
            result = load_trial(proof, factor, 0.2)
            self.assertEqual(result["verified"], 20 * factor)
            self.assertEqual(set(result["latency_ms"]), {"busy","quiet"})
