"""Exercise optional contracts without importing providers or retrieving models."""
from hashlib import sha256
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
import sys

from adapters import typed_fixture
from review import Claim, verify


class OptionalContracts(TestCase):
    def test_candidate_must_match_source(self):
        candidate = {"page":1,"quote":"literal"}
        model, agent = Mock(), Mock()
        agent.return_value.run_sync.return_value.output = Claim.model_validate(candidate)
        with patch.dict(sys.modules, {
            "pydantic_ai": SimpleNamespace(Agent=agent),
            "pydantic_ai.models.test": SimpleNamespace(TestModel=model),
        }):
            for content, supported in ((b"literal", True), (b"unsupported", False)):
                result = typed_fixture(content, sha256(content).hexdigest(), candidate)
                self.assertEqual(bool(result), supported)
            model.assert_called_with(custom_output_args=candidate)
            agent.assert_called_with(model.return_value, output_type=Claim)

    def test_parser_page_origin(self):
        class Element:
            metadata = SimpleNamespace(page_number=2)

            def __str__(self):
                return "sample"
        partition_pdf = Mock(return_value=[Element()])
        payload = b"synthetic fixture"
        with patch.dict(sys.modules, {
            "unstructured.partition.pdf": SimpleNamespace(partition_pdf=partition_pdf),
        }):
            for page in [1,2]:
                result = verify(payload, sha256(payload).hexdigest(), "unstructured",
                                {"page":page, "quote":"sample"})
                self.assertEqual(bool(result), page == 2)
            Element.metadata.page_number = None
            with self.assertRaises(ValueError):
                verify(payload, sha256(payload).hexdigest(), "unstructured",
                       {"page":2, "quote":"sample"})
