# Admetos agent caller

`admetos-agent` 0.10.0rc1 is a private preview for a trusted Python host. It runs a bounded turn as one independently verified agent. Generate an annotated client for selected tools in a reviewed application, authorize each exact call, retain a durable claim before sending a change and check its receipt after a lost reply.

The base wheel uses Python 3.11 or newer, including `sqlite3`. It has no runtime dependencies. The host can provide its own verified credentials and transport. The optional `gateway` extra supplies HTTPX and PyJWT adapters. In a fresh environment, install the bundled `requirements-gateway.txt` with `pip install --only-binary=:all: --require-hashes -r requirements-gateway.txt` before installing the local wheel with the extra and `--no-index`. Recheck dependencies and their supported platforms before production use. No account, credential or policy is included.

## Run the offline example

Use a fresh directory for the environment. From the root of the reviewed Admetos developer kit on Linux or macOS, run

```sh
python3 -m venv ../agent-env
../agent-env/bin/python -IB -m pip install --no-index --no-deps python/*.whl
../agent-env/bin/python -B python/notes.py
```

The local fixture loses the reply after one simulated save. A new turn reopens a private SQLite file and checks the receipt. It should print `Service commits = 1`. Only the fixture deletes the log on exit.

## Generate a client

Obtain `contract.v1.json` from an application build after it has passed Admetos conformance and release review. Choose a new output file, keep it with your host and check it into a private repository. To reproduce the shipped example, run

```sh
../agent-env/bin/python -IB -m admetos_agent python/contract.v1.json \
  --tool get --tool save --tool receipt --output python/field_notes.py --check
```

For a new binding omit `--check` and change `--output`. A different contract digest requires fresh review, even when a tool retains its old name. The generated module exports `load(path)`, `Client(turn)`, `TOOLS` and `CONTRACT_DIGEST`.

## Before connecting a service

- Read `architecture/python.md` and `architecture/operations.md` in the kit, or `platform/docs/sdk/v1/` in the checkout. Run `python/examples/notes.py` from the kit as `python/notes.py` with the generated module and fixture beside it.
- Bind the host to one agent, tenant, approved release and issuer. Keep tokens, keys, review objects, journal, descriptors, operation ids and receipts away from a model. A model can supply a proposal. The host selects the action and decides whether to send it.
- The HTTPS adapter reads the host's current public keys twice per verification under a five-second deadline. Supply a bounded, local snapshot. Refresh it independently from a pinned issuer, remove retired keys immediately and stop serving it when stale. Never select a key source from a token. Each typed call requires all its declared permissions on the current token.
- Retain one private SQLite journal for all restarts and every Python and TypeScript process that can submit for this caller. Use one local machine, file path and volume. Stop on lost or uncertain storage. Never create a replacement as an automatic recovery step.
- A missing receipt, hold, refusal, deadline or exception never permits an automatic second write. Reconcile by reading with current authority. The Python caller cannot approve or continue a held change.

Application services, manifests, policy, installation and record ownership follow the platform SDK. This preview does not provide a Python server, model sandbox or general MCP client. No public registry release has been made.
