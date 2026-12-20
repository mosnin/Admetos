"""Optional ports for disposable providers. Clients are injected, never auto discovered."""
import hashlib
import json
from dataclasses import dataclass
from uuid import UUID

from review import Claim, review


@dataclass(frozen=True)
class Job:
    # Deployment and job references are opaque. Never serialize a grant or a source document.
    installation: UUID
    operation: UUID

    def __post_init__(self):
        if not all(isinstance(k, UUID) for k in (self.installation, self.operation)):
            raise ValueError("invalid job identifiers")

    @property
    def key(self):
        return f"review.{self.installation.hex}.{self.operation.hex}"


async def dispatch(job: Job, *, jetstream=None, temporal=None):
    """Use only the transport selected for this installation. No automatic fallback."""
    if (jetstream is None) == (temporal is None):
        raise ValueError("select one runner")
    if jetstream is not None:
        return await jetstream.publish(
            f"reviews.{job.installation.hex}", job.operation.hex.encode("ascii"),
            headers={"Nats-Msg-Id": job.key}, timeout=2,
        )
    from temporalio.common import WorkflowIDReusePolicy
    return await temporal.start_workflow(
        "AdmetosReviewV1", job.operation.hex, id=job.key,
        task_queue=f"reviews.{job.installation.hex}",
        id_reuse_policy=WorkflowIDReusePolicy.REJECT_DUPLICATE,
    )


async def deliver(message, installation: UUID, resolve):
    """Resolve from the local registry and reconcile at the receiver before acknowledging."""
    if message.subject != f"reviews.{installation.hex}":
        raise ValueError("installation mismatch")
    raw = message.data.decode("ascii")
    if len(raw) != 32 or UUID(hex=raw).hex != raw:
        raise ValueError("invalid reference")
    job = Job(installation, UUID(hex=raw))
    if message.headers.get("Nats-Msg-Id") != job.key:
        raise ValueError("operation mismatch")
    outcome = await resolve(job)
    if outcome in ("done", "committed"):
        await message.ack()
    return outcome


def public_schema(cache, installation: UUID, digest: str, read):
    """Valkey is an optional cache for public schemas pinned by the caller."""
    key = f"schema:v1:{installation.hex}:{digest}"
    try:
        hit = cache.get(key)
    except Exception:
        hit = None
    if isinstance(hit, bytes) and hashlib.sha256(hit).hexdigest() == digest:
        return hit
    data = read()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("schema revision mismatch")
    try:
        cache.set(key, data, ex=120)
    except Exception:
        pass
    return data


def typed_fixture(data: bytes, revision: str, proposal: dict):
    """Optional Pydantic AI contract rehearsal. TestModel never uses an inference provider."""
    from pydantic_ai import Agent
    from pydantic_ai.models.test import TestModel
    agent = Agent(TestModel(custom_output_args=proposal), output_type=Claim)
    candidate = agent.run_sync("Return the synthetic review proposal.").output
    return review(data, revision, "text", candidate.model_dump())


def research_fixture(*, private: bool, approved: bool, budget: int, sample: bytes):
    """Offline comparison only. No vendor connection or acceptance of caller URLs."""
    if private or not approved or type(budget) is not int or budget < 1:
        raise PermissionError("external research unavailable")
    record = json.loads(sample)
    if set(record) != {"source", "citation"} or record["source"] != "public.example":
        raise ValueError("unknown fixture")
    citation = UUID(record["citation"])
    return {"provider": "oxylabs-fixture", "evidence": citation.hex, "spent": 0}
