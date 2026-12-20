from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock, patch
from uuid import UUID
import hashlib
import json
import sys

from adapters import Job, deliver, dispatch, public_schema, research_fixture


class Ports(IsolatedAsyncioTestCase):
    async def test_fleet_and_redelivery(self):
        job = Job(UUID(int=1), UUID(int=2))
        bus = AsyncMock()
        await dispatch(job, jetstream=bus)
        (subject, data), kwargs = bus.publish.call_args
        msg = SimpleNamespace(subject=subject, data=data, headers=kwargs["headers"], ack=AsyncMock())
        resolve = AsyncMock(side_effect=["held", "indeterminate", "committed", "done"])
        for i in range(4):
            await deliver(msg, job.installation, resolve)
            self.assertEqual(msg.ack.await_count, max(0, i-1))
        resolve.assert_called_with(job)
        with self.assertRaises(ValueError):
            await deliver(msg, UUID(int=3), resolve)
        with self.assertRaises(ValueError):
            await dispatch(job, jetstream=bus, temporal=AsyncMock())
        bus.publish.assert_awaited_once()

    async def test_temporal_contract(self):
        client = AsyncMock()
        common = SimpleNamespace(WorkflowIDReusePolicy=SimpleNamespace(REJECT_DUPLICATE=3))
        job = Job(UUID(int=1), UUID(int=2))
        with patch.dict(sys.modules, {"temporalio.common":common}):
            await dispatch(job, temporal=client)
        client.start_workflow.assert_awaited_once_with(
            "AdmetosReviewV1", job.operation.hex, id=job.key,
            task_queue="reviews."+job.installation.hex, id_reuse_policy=3)

    def test_schema_unavailable_or_stale(self):
        value = b"schema"
        digest = hashlib.sha256(value).hexdigest()
        read, cache = Mock(return_value=value), Mock()
        cache.get.side_effect = [OSError(), b"old", value, None]
        cache.set.side_effect = OSError()
        for _ in range(3):
            self.assertEqual(public_schema(cache, UUID(int=1), digest, read), value)
        self.assertEqual(read.call_count, 2)
        with self.assertRaises(ValueError):
            public_schema(cache, UUID(int=2), digest, lambda: b"changed")

    def test_external_research_closed(self):
        sample = json.dumps({"source":"public.example","citation":UUID(int=4).hex}).encode()
        for private, approved, budget in [(True,True,1),(False,False,1),(False,True,0)]:
            with self.assertRaises(PermissionError):
                research_fixture(private=private, approved=approved, budget=budget, sample=sample)
        self.assertEqual(research_fixture(private=False, approved=True, budget=1, sample=sample)["spent"],0)
