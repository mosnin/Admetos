# Files inside Admetos

Open **Files** in the signed-in Admetos sidebar or navigate to `/files`. The account switcher controls the workspace. The service, package, API, object identifiers and installed product scopes keep the internal name `drive` for compatibility. Existing `/drive` links still work.

## Try the panel

Use Node 24, pnpm, Chromium and OpenSSL. From the repository's `platform` directory on a desktop, run

```sh
pnpm install --frozen-lockfile
pnpm --filter @admetos/e2e files:local --pair
```

Wait for the two windows to finish signing in. Open a sample document, share it with the second account, confirm it appears in **Shared with me**, then remove access. Try **Chat → Ask Files** to pick a saved file elsewhere in Admetos. The [walkthrough](../../docs/testing/files-session.md) explains how to install Chromium, start empty or run headlessly.

This command uses disposable accounts, local Workers and local D1 and R2 storage. Use synthetic files. Closing the session removes the local data.

## Where to work

Start with the [service map](../../docs/design/files.md) for request paths, access rules and code ownership. The [architecture decision](../../docs/adr/0079-files-service-boundaries.md) explains the consistency boundary. The [transfer protocol](../../docs/design/files-uploads.md) follows a save across D1, R2, inspection and recovery.

| Task | Start here |
| --- | --- |
| Browse, upload, search, preview and edit | [Panel guide](../../docs/design/files-panel.md), [shell page](../web/src/pages/drive.tsx), [Files components](../web/src/pages/files/), [user guide](../../docs/specs/files.md) |
| Integrate another product | [Picker and permissions](../../docs/specs/files-products.md), [SDK](../../packages/sdk/src/files.ts) |
| Find what imports a module | [Dependency map and examples](../../docs/design/files.md#the-dependency-rules) · `pnpm --filter @admetos/e2e files:map` |
| Trace a request | [Gateway guide](../../docs/design/files-gateway.md), [Web Worker](../web/worker/drive.ts), [Files Worker](src/index.ts), [HTTP routes](src/app.ts) |
| Review access | [Authority](src/access/authority.ts), [delivery rules](src/access/delivery.ts), [sharing](../../docs/specs/files-sharing.md) |
| Change a save | [Reservation](src/uploads/reservations.ts), [completion](src/uploads/complete.ts), [R2 adapter](src/blob.ts), [D1 migrations](migrations/) |
| Investigate delayed work | [Maintenance](src/jobs/sweep.ts), [read-only health check](scripts/files-health.mjs), [recovery steps](../../docs/runbooks/files-recovery.md#investigate-a-cleanup-backlog) |
| Exercise changes | [Service tests](test/), [browser scenarios](../../e2e/files/), [acceptance commands](../../docs/testing/files.md) |
| Review coverage | [Google Drive comparison and release checks](../../docs/testing/files-coverage.md) |

## Before connecting a real account

From `platform`, run `pnpm --filter @admetos/drive files:config` for a local configuration check. Follow the [Cloudflare runbook](../../docs/runbooks/files.md) to review the target, account authority, private bucket, D1 migrations, secrets, scanner and scheduled cleanup. Keep the sample identities and test Workers on loopback.

The storage path supports files up to 5 GiB. The [reference scanner](scanner/README.md) defaults to 512 MiB per file. The effective limit also depends on the workspace quota and available storage. Private [preview, OCR and transcription services](../../docs/runbooks/files-processors.md) are optional.

Use the [live proof procedure](../../docs/testing/files-proof.md) to check separately signed-in sessions, byte integrity and revocation in an authorized environment. Verify [recovery and reconciliation](../../docs/runbooks/files-recovery.md) before enabling paid storage.
