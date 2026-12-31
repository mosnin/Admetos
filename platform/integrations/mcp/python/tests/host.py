"""Private stdin fixture for the TypeScript test. No sockets or production keys."""

import asyncio
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

from pydantic import Field

from admetos_mcp import (
    PROTOCOL,
    READ_REDEMPTIONS_SQL,
    READ_SCOPES,
    Access,
    Catalog,
    LocalContext,
    LocalGrant,
    LocalKey,
    LocalProduct,
    LocalRead,
    LocalRecordGrant,
    LocalRecordTarget,
    LocalResult,
    Principal,
    Product,
    PublicKeys,
    Read,
    Record,
    sqlite_read_redemptions,
    verify_read_redemptions,
)
from admetos_mcp._codec import CREDENTIAL_PREFIXES, digest
from admetos_mcp.identity import verify


class Lookup(Record):
    record: str = Field(min_length=1, max_length=80)
    hint: float | None = None


class Label(Record):
    title: str = Field(max_length=200)
    kind: str = Field(max_length=12)


async def run(data):
    if "spent" in data:
        primary = Path(data["primary"])

        async def connect(index):
            return sqlite_read_redemptions(primary)

        retries = await asyncio.gather(
            *(sqlite_read_redemptions(primary)(row["ticket"], row["expires_at"]) for row in data["spent"])
        )
        return {
            "report": await verify_read_redemptions(connect),
            "denied": sum(v is False for v in retries),
            "schema": READ_REDEMPTIONS_SQL,
        }
    if "vectors" in data:
        return [digest({"method": "tools/call", **vector}) for vector in data["vectors"]]
    counts = {"lookups": 0, "reads": 0}

    def current(actor: Principal) -> bool:
        return (
            data["current"]
            and actor.workspace == data["workspace"]
            and actor.id == data["subjects"].get(actor.kind)
        )

    async def authorize(actor: Principal, access: Access) -> frozenset[str]:
        counts["lookups"] += 1
        if not current(actor) or (access.purpose == "call" and access.arguments.record != "visible"):
            return frozenset()
        return frozenset(access.names)

    async def lookup(actor: Principal, args: Lookup) -> Label:
        counts["reads"] += 1
        if not current(actor) or args.record != "visible":
            raise PermissionError()
        return Label(title="Sample · 旅行", kind=actor.kind)

    catalog = Catalog(
        "notes",
        "https://notes.example.com/mcp",
        [
            Read(
                name=name,
                description="Read a visible note title.",
                arguments=Lookup,
                result=Label,
                scopes=("context:read",),
                principals=principals,
                person_roles=roles,
                read_ticket=data.get("guarded") if name == "note.get" else None,
                execute=lookup,
            )
            for name, principals, roles in (
                ("note.get", ("person", "agent"), None),
                ("owner_view", ("person",), ("owner",)),
            )
        ],
    )
    if "proofs" in data:
        snapshot = PublicKeys(data["jwks"])

        def approve(token, params, receipt):
            try:
                credential = verify(
                    token,
                    snapshot,
                    data["issuer"],
                    catalog.app,
                    catalog.destination,
                    catalog.names,
                    catalog.namespace,
                )
                return credential.covers("tools/call", params, receipt)
            except (KeyError, TypeError, ValueError):
                return False

        return "".join("1" if approve(*case) else "0" for case in data["proofs"])

    if "request" not in data:
        return {
            "listing": catalog.listing,
            "mcp": catalog.mcp,
            "auth": catalog.auth,
            "scopes": READ_SCOPES,
            "protocol": PROTOCOL,
            "prefixes": CREDENTIAL_PREFIXES,
        }

    snapshot = PublicKeys(data["jwks"])

    async def keys():
        return snapshot

    app = Product(
        catalog,
        version="1.0.0",
        issuer=data["issuer"],
        keys=keys,
        authorize=authorize,
        redeem=sqlite_read_redemptions(Path(data["primary"])) if data.get("primary") else None,
    )
    if binding := data.get("localBinding"):

        async def resolve(key: LocalKey):
            counts["lookups"] += 1
            if (
                key.issuer != data["issuer"]
                or key.app != catalog.app
                or key.workspace != data["workspace"]
                or key.subject != data["subjects"].get(key.kind)
                or key.client_id not in binding["clients"][key.kind]
                or not data["current"]
            ):
                return None
            person = key.kind == "person"
            return LocalGrant(
                key=key,
                workspace_id="space-a",
                actor_id="local-" + key.kind,
                grant_id="link-a",
                revision="rev-1",
                active=True,
                role="owner" if person else "agent",
                membership_version=binding["membershipVersion"] if person else None,
                tools=frozenset(catalog.names),
            )

        counts["joined"] = 0

        async def resolve_record(key: LocalKey, target: LocalRecordTarget):
            counts["joined"] += 1
            grant = await resolve(key)
            if not grant or target.tool != "note.get" or target.record_id != "visible":
                return None
            return LocalRecordGrant(
                grant=grant,
                tool="note.get",
                record_id="visible",
                minimum_role="member" if key.kind == "person" else "agent",
                granted=True,
            )

        async def permit(context: LocalContext, args: Lookup):
            return context.workspace_id == "space-a" and args.record == "visible"

        async def query(context: LocalContext, args: Lookup):
            counts["reads"] += 1
            if not await permit(context, args) or context.actor_id != "local-" + context.kind:
                return None
            return LocalResult(
                workspace_id="space-a",
                actor_id="local-" + context.kind,
                grant_id="link-a",
                revision=binding["revision"],
                tool="note.get",
                record_id="visible",
                minimum_role="member" if context.kind == "person" else "agent",
                granted=True,
                value=Label(title="Sample · 旅行", kind=context.kind),
            )

        app = LocalProduct(
            catalog.app,
            catalog.url,
            [
                LocalRead(
                    name=t.name,
                    description=t.description,
                    scopes=t.scopes,
                    principals=t.principals,
                    person_roles=t.person_roles,
                    read_ticket=t.read_ticket,
                    record_id_field="record" if t.name == "note.get" else None,
                    arguments=Lookup,
                    result=Label,
                    authorize=permit,
                    query=query,
                )
                for t in catalog.tools.values()
            ],
            version="1.0.0",
            issuer=data["issuer"],
            keys=keys,
            resolve=resolve,
            resolve_record=resolve_record,
            redeem=sqlite_read_redemptions(Path(data["primary"])) if data.get("primary") else None,
        )
        if (app.catalog.listing, app.catalog.mcp) != (catalog.listing, catalog.mcp):
            raise ValueError("Local binding changed the public catalog")
    request = data["request"]
    url = urlsplit(request["url"])
    scope = {
        "type": "http",
        "method": request["method"],
        "scheme": url.scheme,
        "path": url.path,
        "raw_path": url.path.encode(),
        "query_string": url.query.encode(),
        "headers": [(k.encode(), v.encode()) for k, v in request["headers"].items()]
        + [(b"host", url.netloc.encode())],
    }
    queue = asyncio.Queue()
    body = request["body"].encode()
    queue.put_nowait({"type": "http.request", "body": body[:37], "more_body": True})
    queue.put_nowait({"type": "http.request", "body": body[37:]})
    sent = []

    async def send(event):
        sent.append(event)

    await app(scope, queue.get, send)
    return {
        "status": sent[0]["status"],
        "body": sent[1]["body"].decode(),
        "headers": {k.decode(): v.decode() for k, v in sent[0]["headers"]},
        **counts,
    }


if __name__ == "__main__":
    limit = 4 * 1024 * 1024
    if sys.argv[1:] == ["--requests"]:
        while line := sys.stdin.buffer.readline(limit + 1):
            if len(line) > limit or not line.endswith(b"\n"):
                raise SystemExit(2)
            print(json.dumps(asyncio.run(run(json.loads(line)))), flush=True)
    else:
        print(json.dumps(asyncio.run(run(json.loads(sys.stdin.buffer.read(limit))))))
