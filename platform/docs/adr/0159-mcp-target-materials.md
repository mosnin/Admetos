# 0159 Measure Worker JavaScript from the reviewed target

Branch decision, 28 December 2026. Extends [deployment overlays](0150-mcp-targets.md) and [build materials](0147-mcp-build-materials.md). See the [operator procedure](../runbooks/mcp-targets.md#measure-the-target-build).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D480 | Derive the build input from the pinned target and the same verified source. | A source-tree bundle can contain a different manifest or host. Rechecking the overlay requires the original compiler and input. |
| D481 | Pin the inventory generator, the licence metadata reader and the site ecosystem registry in the source digest. | Web uses the registry at build time. A file outside an app's source directory can change the bundle. Changing an input requires a fresh target review. |
| D482 | Compare the supplied overlay twice. Assemble the copy from newly generated files only. | An additional file or link in a supplied overlay must never become a build instruction. The temporary tree consumes local storage. |
| D483 | Restore the pinned workspace using pnpm 10.28.0, the frozen lock and an explicit local cache. Disable installation scripts, pnpmfile hooks and online resolution. | Links to a developer checkout can silently pull the original application into the target. The dry run needs a populated, trusted package cache. |
| D484 | Resolve every Worker input in the isolated workspace. Use the same CycloneDX component and contribution checks as the tested default Worker build. | An unknown runtime import, dependency location or output type requires review. Bundled JavaScript evidence remains separate from the broader dependency graph. |
| D485 | Compile all 13 target Worker entry points. Use an empty generated Web asset directory and omit licensed Web icons. | Worker code can be measured without publishing a Web build. Operators must verify actual Web and Accounts assets separately. |
| D486 | Include the exact target review ID in the target inventory. Leave the original local inventory format unchanged. | Binding changes and suspensions can preserve JavaScript bytes. A new target always gets a separately identified inventory. |
| D487 | Check a separately retained inventory pin before writing the optional new file. Never replace an existing artifact. | Comparing a report with a digest found beside it cannot establish approval. Operator storage and independent record custody are required. |
| D488 | Emit the measured target, environment tier, build ID and sorted active product release IDs for independent review. | Every permitted product must appear in the reviewer policy. A suspended product is still compiled and measured. Re-enabling it needs new evidence. |

## Scope

The output binds one deployment input to one set of local JavaScript bytes. The same target can produce different measurements when a build dependency or compiler changes. Review the dependency tree, toolchain and installation source independently. Static deployment assets, secrets, service identities, accounts, storage, network policy and runtime behavior need separate verification.

Source and target checks assume operator-owned, quiescent directories and a trusted toolchain. The source digest is intentionally broader than the Worker imports. The dry run can stop if an input changes that contributes no code. A completed dry run neither provisions resources nor tests deployment. Compare the actual pipeline's bundle hashes, configuration and assets before routing traffic.
