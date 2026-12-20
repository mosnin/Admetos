"""Local, read only Symbolic fixture. Only a verified receipt may leave the worker."""
import hashlib
import io
import json
import os
import resource
import subprocess
import sys
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_BYTES = 4 * 1024 * 1024
MAX_PAGES = 100
MAX_CHARS = 200_000


class Claim(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)
    page: int = Field(ge=1, le=MAX_PAGES)
    quote: str = Field(min_length=1, max_length=512)


class Receipt(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    page: int = Field(ge=1, le=MAX_PAGES)
    parser: Literal["text", "pypdf", "unstructured"]
    schema_version: Literal[1] = 1


def partition(data: bytes, parser: str) -> list[str]:
    """For trusted fixtures only. Run in a network denied sandbox for private inputs."""
    if not 0 < len(data) <= MAX_BYTES:
        raise ValueError("document size")
    if parser == "text":
        pages = data.decode("utf8").split("\f")
    elif parser == "pypdf":
        from pypdf import PdfReader
        pdf = PdfReader(io.BytesIO(data), strict=True)
        if pdf.is_encrypted or len(pdf.pages) > MAX_PAGES:
            raise ValueError("unsupported document")
        pages = [page.extract_text() for page in pdf.pages]
    elif parser == "unstructured":
        from unstructured.partition.pdf import partition_pdf
        elements = partition_pdf(file=io.BytesIO(data), strategy="fast",
                                 languages=["eng"], infer_table_structure=False)
        pages = []
        for element in elements:
            number = element.metadata.page_number
            if type(number) is not int or not 1 <= number <= MAX_PAGES:
                raise ValueError("missing source location")
            while len(pages) < number:
                pages.append("")
            pages[number - 1] += str(element) + "\n"
    else:
        raise ValueError("unavailable parser")
    if not 1 <= len(pages) <= MAX_PAGES or sum(map(len, pages)) > MAX_CHARS:
        raise ValueError("document limits")
    return pages


def verify(data: bytes, revision: str, parser: str, proposal: dict) -> Receipt | None:
    """Check literal support, not semantic truth. No tools or inference permission."""
    claim = Claim.model_validate(proposal)
    if hashlib.sha256(data).hexdigest() != revision or not claim.quote.strip():
        return None
    pages = partition(data, parser)
    if claim.page > len(pages) or claim.quote not in pages[claim.page - 1]:
        return None
    return Receipt(revision=revision, page=claim.page, parser=parser)


def review(data: bytes, revision: str, parser: str, proposal: dict) -> Receipt | None:
    if not 0 < len(data) <= MAX_BYTES or hashlib.sha256(data).hexdigest() != revision:
        return None
    try:
        claim = Claim.model_validate(proposal)
        if parser not in ("text", "pypdf", "unstructured"):
            return None
        request = json.dumps([revision, parser, claim.model_dump()]).encode() + b"\n" + data
        result = subprocess.run(
            [sys.executable, "-I", str(Path(__file__).resolve()), "worker"],
            input=request, timeout=12, capture_output=True, check=True,
            env={"PATH": os.defpath, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"},
        )
        receipt = Receipt.model_validate_json(result.stdout)
        if (receipt.page, receipt.parser, receipt.revision) == (claim.page, parser, revision):
            return receipt
    except (ValueError, OSError, subprocess.SubprocessError):
        pass
    return None


if __name__ == "__main__" and sys.argv[1:] == ["worker"]:
    resource.setrlimit(resource.RLIMIT_CPU, (8, 8))
    resource.setrlimit(resource.RLIMIT_AS, (1024**3, 1024**3))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    try:
        rev, engine, candidate = json.loads(sys.stdin.buffer.readline(8192))
        verified = verify(sys.stdin.buffer.read(MAX_BYTES + 1), rev, engine, candidate)
        if verified:
            print(verified.model_dump_json())
    except Exception:
        sys.exit(1)
