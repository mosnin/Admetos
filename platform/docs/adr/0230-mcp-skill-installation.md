# 0230 Local skill installation and verification

29 December 2026. Applies to [standalone files](../../integrations/mcp/README.md#verify-a-skill-selection) copied from this release. For independently maintained instructions use [the private kit contract](0225-mcp-client-guides.md).

Some hosts load every file under a configured skills directory. Choosing the right MCP tools in Accounts still leaves a separate question for the host. Which local instructions did the owner approve, and did another skill enter the directory?

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1574 | Keep the seven general agent instructions, selected product guides and two maintainer skills as the standard sets. | Existing hosts can continue installing several sets into one trusted folder. |
| D1575 | Provide separate `governed` and `practice` choices. Neither belongs to `all`. | One refers to a narrowly delegated live run, the other to synthetic data. Both require distinct host configuration. |
| D1576 | Check the same UTF-8 file, bounded size, plain front matter, heading and exact release content on the gateway and standalone paths where both exist. | Prevent unexplained differences between local and wire instructions. |
| D1577 | Recheck registry approvals for products and the reviewed workflow source for the generated shared skill. | A local instruction change can invalidate an earlier review even when a tool name stays fixed. |
| D1578 | Produce a deterministic plan without examining a destination. | Release review can happen off the target machine. No host path, configuration or token belongs in the plan. |
| D1579 | Bind the set, exact mode, release version and each file's name, byte count and digest. Keep the order independent of product argument order. | An approval must change when the selected instructions or tree rules change. |
| D1580 | Accept an optional operator-provided selection ID before examining the destination. | A mismatch cannot leave a new directory. Reviewers must obtain the value through a trusted channel. |
| D1581 | Offer exact mode for a dedicated folder. Check every entry, including hidden names. | In a shared folder other instructions can remain active. Exact mode deliberately rejects such a folder. |
| D1582 | Check the directory path in exact mode and require regular files. Reject extra file links and group or other writes on POSIX in the exact tree. | File identity checks complement a trusted parent and user. ACL and process isolation remain OS responsibilities. |
| D1583 | Bound file reads on an open handle. Recheck size and identity, disallow final links and read at most one byte above the stated size. | Stop on an invalid or growing file without allocating for its new length. |
| D1584 | Check existing selections before adding missing entries and again after writes. Create each new entry exclusively. | Installation does not repair an incomplete directory or silently replace an edit. It may stop between files. |
| D1585 | Support verification without a write, including for an absent destination. | A deployment gate can detect missing files before allowing the host to start. |
| D1586 | Test every product subset in this release and all combinations of five installation faults. | The checks can be repeated from release files. Keep future CI bounded beyond eight products by checking each additional product and the complete selection. |
| D1587 | Leave product rights, host trust and credential lifecycle outside the file check. | Instructions can influence a model. The live gateway enforces permissions independently. |

## Selection ID

The [plan](../../integrations/mcp/skill-selection.mjs) emits `format`, `version`, `set`, `exact`, `entries` and `id`. Each entry contains `name`, `size` and `digest`. File and selection hashes use SHA-256 with lowercase hexadecimal and a `sha256:` prefix. The input for a file is the entire file including front matter and the final newline.

Compute the ID from this ordered array. Serialize as compact JSON in UTF-8 without a BOM or trailing newline. The names here are ASCII. The version comes from the client release.

```js
["admetos.skill-selection/v1", version, set, exact,
  entries.map(({ name, size, digest }) => [name, size, digest])]
```

Sort the entries by ascending skill name. Count bytes, including non-ASCII text. Only unique names are permitted. A release digest detects changes relative to the recorded approval. Authenticate the release code and review the file contents independently. A compromised reviewer or checkout can supply a different plan.

## Operating boundary

Use a private target with trusted parents. The [CLI](../../integrations/mcp/install-skills.mjs) cannot prevent a privileged process from changing a file mid-install, detect every filesystem alias or check a host's other search paths. It makes no transactional guarantee across files. Verify a complete directory before switching the host. Leave an interrupted or unexpected tree out of the search path. Check an old tree with its own release when rolling back. Revocation of a server grant must still happen at the issuer.

See [offline verification](../testing/mcp-evidence.md#local-skill-selections).
