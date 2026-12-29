"""Admetos read-only MCP adapter for a product's ASGI service."""

from ._codec import PROTOCOL
from .catalog import READ_SCOPES, Catalog, Read, Record
from .identity import IssuerKeys, Principal, PublicKeys
from .product import Access, Product
from .redemptions import READ_REDEMPTIONS_SQL, sqlite_read_redemptions, verify_read_redemptions

__all__ = [
    "PROTOCOL",
    "READ_REDEMPTIONS_SQL",
    "READ_SCOPES",
    "Access",
    "Catalog",
    "IssuerKeys",
    "Principal",
    "Product",
    "PublicKeys",
    "Read",
    "Record",
    "sqlite_read_redemptions",
    "verify_read_redemptions",
]
