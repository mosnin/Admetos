import hashlib
import io
import unittest
from reportlab.pdfgen.canvas import Canvas
from review import MAX_BYTES, review, verify


class LocalReview(unittest.TestCase):
    def test_two_page_pdf(self):
        out = io.BytesIO()
        pdf = Canvas(out)
        for item in ("review first", "local evidence"):
            pdf.drawString(50, 500, item)
            pdf.showPage()
        pdf.save()
        data = out.getvalue()
        revision = hashlib.sha256(data).hexdigest()
        claim = dict(page=2, quote="local evidence")
        receipt = review(data, revision, "pypdf", claim)
        self.assertEqual(receipt.page, 2)
        self.assertNotIn(claim["quote"], receipt.model_dump_json())
        self.assertIsNone(verify(data, revision, "pypdf", {**claim, "page": 1}))
        self.assertIsNone(review(data + b"edit", revision, "pypdf", claim))

    def test_no_implicit_fallback_or_extra_fields(self):
        data = b"accepted"
        rev = hashlib.sha256(data).hexdigest()
        claim = dict(page=1, quote="accepted")
        self.assertTrue(review(data, rev, "text", claim))
        for bad in (dict(page="1", quote="accepted"), dict(**claim, action="send"),
                    dict(page=1, quote="absent"), dict(page=1, quote=" ")):
            self.assertIsNone(review(data, rev, "text", bad))
        self.assertIsNone(review(data, rev, "remote", claim))
        self.assertIsNone(review(data, rev, "pypdf", claim))
        large = b"a" * (MAX_BYTES + 1)
        self.assertIsNone(review(large, hashlib.sha256(large).hexdigest(), "text", claim))
