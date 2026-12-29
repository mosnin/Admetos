"""Focused link checks. Run with the reader's normal build dependencies."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import build


class ChapterLinks(unittest.TestCase):
    def test_cross_references(self):
        for title in ("versions", "assurance"):
            source = build.DOCS / (title + ".md")
            href = "webhooks.md#verify-one-delivery"
            self.assertIn("](" + href + ")", build.read(source))
            self.assertEqual(build.checked_link(href, source, {}), "#webhooks--verify-one-delivery")

    def test_scoped_headings(self):
        with TemporaryDirectory() as directory:
            source = Path(directory).resolve() / "page.md"
            source.write_text("# Title\n## User **identity**\n### Details\n## Same\n### Same\n", encoding="utf-8")
            with patch.dict(build.PAGE_IDS, {source: "guide"}):
                self.assertEqual(build.checked_link("page.md", source, {}), "#guide")
                self.assertEqual(build.checked_link("#details", source, {}), "#guide--details")
                self.assertEqual(build.checked_link("page.md#user-identity", source, {}), "#guide--user-identity")
                outside = "https://example.invalid/doc#same"
                self.assertEqual(build.checked_link(outside, source, {}), outside)
                for href in ("#", "#same", "#title", "#none", "page.md#details#more", "missing.md#details"):
                    with self.subTest(href=href), self.assertRaises(ValueError):
                        build.checked_link(href, source, {})


if __name__ == "__main__":
    unittest.main()
