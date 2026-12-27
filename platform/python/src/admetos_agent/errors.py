"""Stable categories. Do not include credentials, requests or service details."""

from typing import Literal

Code = Literal[
    "invalid_argument",
    "invalid_response",
    "unsupported_contract",
    "forbidden",
    "unauthenticated",
    "unavailable",
    "conflict",
    "capacity_exhausted",
    "deadline_exceeded",
    "closed",
    "storage",
    "storage_busy",
]


class AdmetosError(Exception):
    """A local failure. An exception never grants permission to resubmit."""

    code: Code

    def __init__(self, code: Code) -> None:
        super().__init__(code)
        self.code = code
