"""Admetos read-only MCP adapter for a product's ASGI service."""

from ._codec import PROTOCOL
from .catalog import READ_SCOPES, Catalog, Read, Record
from .identity import IssuerKeys, Principal, PublicKeys
from .local import (
    LocalContext,
    LocalGrant,
    LocalKey,
    LocalProduct,
    LocalRead,
    LocalRecordGrant,
    LocalRecordTarget,
    LocalResult,
)
from .postgres import POSTGRES_READ_REDEMPTIONS_SQL, postgres_read_redemptions
from .product import Access, Product
from .redemptions import (
    READ_REDEMPTIONS_SQL,
    sqlite_read_redemptions,
    verify_read_redemptions,
)

__all__ = [
    "POSTGRES_READ_REDEMPTIONS_SQL",
    "PROTOCOL",
    "READ_REDEMPTIONS_SQL",
    "READ_SCOPES",
    "Access",
    "Catalog",
    "IssuerKeys",
    "LocalContext",
    "LocalGrant",
    "LocalKey",
    "LocalProduct",
    "LocalRead",
    "LocalRecordGrant",
    "LocalRecordTarget",
    "LocalResult",
    "Principal",
    "Product",
    "PublicKeys",
    "Read",
    "Record",
    "postgres_read_redemptions",
    "sqlite_read_redemptions",
    "verify_read_redemptions",
]
