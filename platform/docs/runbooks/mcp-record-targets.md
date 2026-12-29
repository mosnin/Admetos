# Include private record Workers in an MCP target

Use this profile for up to twelve services whose approved operation is `get_record({id})` returning a title, backed by the [record Worker schema and access rules](../specs/mcp-worker-starter.md). The compiler reproduces the exact starter from the trusted checkout. It takes no owner code, SQL, route overrides, file paths or credentials in the input. A service with a different shape or authorization system needs [its own product implementation](../specs/mcp-product-guide.md).

An owner who already operates their own private Worker can use the [independent service workflow](mcp-owner-targets.md). For a mixed target stage the managed record services first.

The organization must control an actual installation, the approved mapping between the Admetos organization and the local workspace, per-user grants, active record ACLs and equivalent revocations. New databases start empty. Use a separate trusted writer to provision those records. An independently maintained copy of an ACL can go stale. Keep that decision in the system of record.

## Rehearse

Start in `platform` with the [target prerequisites](mcp-targets.md#try-a-disposable-rehearsal). Keep all files private. Only local, synthetic identities are used in the following commands.

```sh
set -eu
umask 077
work="$(mktemp -d)"
work="$(cd "$work" && pwd -P)"
pnpm --silent mcp:target --template --records notebooks,projects > "$work/input.json"
pnpm --silent mcp:target --input "$work/input.json" --prepare-records "$work/review"
```

The first command supplies two disabled-by-default additions under `recordServices`. Each has a lowercase `app` ID, a separate HTTPS `origin`, a distinct `databaseId` and a required `enabled` boolean. The `review` starts as `null`. Omit the whole `recordServices` field for the ordinary built-in target. Existing `suspended` settings govern the built-in apps.

For a real release, apply the [target identity requirements](mcp-targets.md#prepare-a-real-configuration) **before** preparing the files. Keep the database identities distinct even for suspended products. Check the first-party namespace, public issuer, Worker names, identity of the database owner, backup and rollback strategy, capacity and outbound key discovery. Do not share a product hostname with another service, the issuer, gateway or a direct browser origin. The manifest includes registration callback examples. Confirm the real owner serves those pages independently of the private Worker.

## Pin the review

`--prepare-records` writes the target's baseline registry to `review/current.json`. Under `review/reviews` each app has its own manifest and complete listing. No registration, key, approval or binding is created. Treat this directory as a private immutable snapshot. Its paths have the exact shape used by [service composition](../specs/mcp-service-composition.md).

1. Review every owner and the complete authority of each manifest. These generated records have `firstParty: false` in the operator pins. The absence of a first-party claim in the manifest is intentional. The ordinary organization administrator installation review still applies.
2. Follow the [individual staging and pinning procedure](../specs/mcp-service-composition.md#2-review-each-app-independently) from the review directory. Use the generated `current.json` for every proposal. Keep each approved stage ID, selected app and the shared registry digest in a separately controlled record. Never take pins from the service being installed.
3. Follow the [whole-set check](../specs/mcp-service-composition.md#3-propose-and-check-the-complete-set). Retain its proposal ID separately. Reproduce the complete set with `--check` and an independent `--expect` before assembling the target.
4. Set `recordServices.review` to the exact two-field object below, substituting the retained values. The schema uses the same pins as the composition command. Do not include a report, token, secret, code path or link to an owner repository. The abbreviated values below are placeholders.
5. Decide which Workers may be reached in this target. An explicit `enabled: true` adds a private service binding and a route. A separate [target review and reproduction](mcp-targets.md#review-render-and-reproduce) binds these decisions. Changing any activation, database placement or approved endpoint changes the target review ID. A changed product base, origin, declaration or listing requires renewed composition. Never copy a rehearsal ID into a real deployment.

```json
{
  "pins": {
    "format": "admetos.mcp-service-pins/v1",
    "baseDigest": "<controlled-common-digest>",
    "services": [
      { "app": "notebooks", "firstParty": false, "proposalId": "<individual-id>" },
      { "app": "projects", "firstParty": false, "proposalId": "<other-individual-id>" }
    ]
  },
  "proposalId": "<controlled-combined-id>"
}
```

## Inspect the compiled service

The compiler runs the repository's trusted generator in a private temporary workspace, with local dependencies and the configured public origin and issuer. It reproduces the combined ID and compares the entire release against the declaration and the gateway validators. It never loads product code from the review tree.

| File under `apps/<id>/` in the overlay | Check |
| --- | --- |
| `admetos.app.json` | One untrusted, fixed single-use person read and explicit `context:read`. Look at the separate registration callbacks and the organization install page. |
| `worker.mjs`, `issuer.mjs`, `product.mjs`, `records.mjs` | Reviewed caller, membership, local record access and single-use ledger. A mismatched origin or issuer stops the Worker. |
| `wrangler.toml` | Named account, one distinct private service and a single D1 database. No public routes, preview URLs, development subdomain, service credentials or issuer binding. |
| `migrations/0001_records.sql` and `0002_redemptions.sql` | Review against a new database and its retention policy. Preserve the primary and ledger through failures and restores. |
| `tsconfig.json` and `worker-component.json` | Use the release SDK and Zod. The component record gives each Worker a distinct identity in the target inventory without changing the dependency lock. |

The [isolated build](mcp-targets.md#measure-the-target-build) measures every Worker, including suspended ones. The active release subject requires evidence from every enabled owner. Preserve the inventory ID, target ID and independent review history. Compare staged and production isolation, then the ordered rollout against the same environment. A suspended Worker still has a registration, database, source, bundle and definition. Confirm its binding and route are both absent. Protect the service from other consumers through deployment controls.

## Verify access and recover

Run the following before a rollout in a trusted checkout with the frozen, populated store. The tests create only synthetic approvals, ephemeral accounts and local databases. They accept no operator configuration.

```sh
pnpm mcp:target:records:test
pnpm mcp:verify:record-routes
pnpm mcp:target:rehearse:records --store "$(pnpm store path)"
```

- Verify the application owner, installation, per-member record permissions and [one-time input selection](../specs/mcp-permissions.md#when-a-product-requires-a-ticket) in the intended environment. Check a neighboring organization, a mismatched record ID and an already spent credential. The synthetic exercise cannot establish production identity, database isolation, external ACL freshness or quotas.
- Check [manual deployment controls](mcp-targets.md#before-opening-traffic) separately. The compiler and SDK never deploy cloud resources. A database-only Worker can still write its ledger. Restrict its access, review backup retention and verify the writer cannot silently remap a grant.
- To pause, set that row's `enabled` to false and repeat target review, build, comparison and owner approval. Also cut off affected callers immediately through existing workspace controls if needed. Stop direct access, handle issued delegations and watch outstanding operations. Preserve the ledger. Before enabling again, verify all grant and ACL revisions and recheck an actual access decision.

See the [decisions](../adr/0215-mcp-record-targets.md) and [local evidence](../testing/mcp-evidence.md#record-service-targets).
