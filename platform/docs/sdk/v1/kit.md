# Admetos application developer kit

Preview 0.9.0 · Architecture v1 · 26 December 2026

Use Node 22.24 or Node 24 and npm. Start in the extracted directory. Verify the files before editing them.

```sh
node verify.mjs
cd field-notes
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

Keep `packs/` next to `field-notes/`. The three Admetos tarballs and their three external dependencies install from local files, even with an empty npm cache. No network, account, secret, cloud resources or payment are needed. `packs/vendor/NOTICE.md` lists versions, licences and integrity values. The file inventory detects changes. It cannot authenticate the source.

A successful run prints `One saved note, one receipt and one event.`, checks the app and its publisher, and validates `dist/admetos-app.json`. The delivery tests deliberately cause failed requests to a local test bus. Look for the ten passing `delivery.` lines at the end.

Run `npm run test:owners` for an optional on-disk example. Five notes move from one writer to two within a temporary directory. The test uses the built-in SQLite driver. It checks interrupted response recovery, stale writer refusal, access as a person and preservation of the original agent receipts and events. See `architecture/owners.md` for the operating limits.

## Start another application

From `field-notes/` after the install, choose a fresh directory and a non-reserved id.

```sh
npx --no-install admetos-create ../team-log --id team-log --origin https://log.example.org --packs ../packs
cd ../team-log
npm install --offline --ignore-scripts --no-audit --no-fund
npm test
```

The generator writes a private project with the same three packages. It never registers or hosts your app. Use the `field-notes/README.md` guide in your copy to adapt the contract, permissions, storage, agent client and delivery schedule.

## Read next

- `architecture/README.md` maps the SDK and its decisions. It contains the guide from `platform/docs/sdk/v1/` and the proposed architecture decision in `architecture/decision.md`. Source paths in the text refer to the companion source checkout.
- `architecture/protocol.md` explains authenticated calls, ambiguous outcomes, agent activity and lifecycle handling.
- `architecture/geometry.md` works from a single owner through a billion synthetic addresses. `architecture/verification.md` records the evidence and its limits.
- `schemas/` contains the machine-readable wire shapes. Use the runtime validators too. The package tarballs contain the public TypeScript declarations and licences.

The sample hosts a downstream tools service in the test process. Real installations require an HTTPS host, an operator registration, a workspace install, current authorization and durable storage. Keep credentials server-side. Review `architecture/operations.md` before a pilot.
