"""Local ASGI requests against a generated, synthetic PostgreSQL port."""

import asyncio
import importlib
import json
import os
import re
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

import asyncpg

from admetos_mcp import PublicKeys


async def dispatch(app, data):
    request = data["request"]
    url = urlsplit(request["url"])
    headers = {k.lower(): v for k, v in request["headers"].items()}
    headers["host"] = url.netloc
    scope = {
        "type": "http",
        "method": "POST",
        "scheme": "https",
        "path": url.path,
        "raw_path": url.path.encode(),
        "query_string": b"",
        "headers": [(k.encode(), v.encode()) for k, v in headers.items()],
    }
    queue = asyncio.Queue()
    await queue.put({"type": "http.request", "body": request["body"].encode()})
    messages = []

    async def send(message):
        messages.append(message)

    await app(scope, queue.get, send)
    if (
        len(messages) != 2
        or messages[0]["type"] != "http.response.start"
        or messages[1]["type"] != "http.response.body"
    ):
        raise ValueError("Invalid ASGI response")
    if data.get("wire") is True:
        return {
            "status": messages[0]["status"],
            "body": messages[1]["body"].decode("utf-8"),
            "headers": [[k.decode("ascii"), v.decode("latin-1")] for k, v in messages[0]["headers"]],
        }
    if messages[0]["status"] == 401 and messages[1]["body"] == b"":
        return {"status": 401, "payload": None}
    return {"status": messages[0]["status"], "payload": json.loads(messages[1]["body"])}


async def main(data):
    root = Path(data["socket"])
    if root.is_symlink() or not re.fullmatch(r"/tmp/admetos-mcp-[A-Za-z0-9]{6}", str(root)):
        raise ValueError("Use the isolated PostgreSQL fixture")
    if root.stat().st_mode & 0o077 or root.stat().st_uid != os.getuid():
        raise ValueError("Private database directory required")
    # The caller creates the product from local templates before spawning.
    sys.path.insert(0, str(root))
    product = importlib.import_module("notebooks.product")
    public = PublicKeys(data["keys"])

    async def keys():
        return public

    def pool(user):
        return asyncpg.create_pool(
            host=str(root),
            port=5432,
            database="postgres",
            user=user,
            ssl=False,
            min_size=1,
            max_size=1,
            command_timeout=12,
            server_settings={"search_path": "pg_catalog", "application_name": "python-generated"},
        )

    async with pool("product_reader") as reader, pool("product_tickets") as tickets:
        sql = importlib.import_module("notebooks.record_store")
        names = {sql.LINK: "identify", sql.ADMIT: "admit", sql.PROJECT: "project"}
        steps = []

        class Reader:
            async def fetch(self, statement, *args):
                steps.append(names[statement])
                return await reader.fetch(statement, *args)

        class Writer:
            @asynccontextmanager
            async def acquire(self):
                async with tickets.acquire() as connection:
                    steps.append("claim")
                    yield connection

        app = product.service(expected=data["expected"], reader=Reader(), tickets=Writer(), keys=keys)
        while data:
            steps.clear()
            reply = await dispatch(app, data)
            print(json.dumps({**reply, "steps": steps}, separators=(",", ":")), flush=True)
            data = await asyncio.to_thread(receive)


def receive():
    limit = 4 * 1024 * 1024
    line = sys.stdin.buffer.readline(limit + 1)
    if not line:
        return None
    if len(line) > limit or not line.endswith(b"\n"):
        raise ValueError("Invalid fixture message")
    return json.loads(line)


if __name__ == "__main__":
    asyncio.run(main(receive()))
