# SDK archive review

**Architecture 1.25 · 28 December 2026 · internal preview**

Use the [release checks](../sdk/v1/verification.md) and the [review guide](../sdk/v1/assurance.md) before trusting any distribution. This check covers the three Admetos npm packages. Verify the kit inventory, vendored dependencies, examples, Python wheel, source distribution and installed consumers separately.

## Build on a trusted checkout

Use the platform's pinned pnpm with Node 22 or 24 and Python 3.11 or newer. Start in `platform/` on a clean checkout with an independently reviewed lockfile. Use a disposable workspace containing no deployment credentials. The pack comparison uses the installed build toolchain. The initial install and consumer smoke test can use the configured package registry. Use an approved registry or a reviewed, prepopulated offline cache.

```sh
pnpm install --frozen-lockfile
pnpm sdk:check
stage="$(mktemp -d)"
python3 -IBS scripts/sdk-pack.py "$stage/packs"
python3 -IBS scripts/sdk-pack.py --check "$stage/packs"
bash ../.github/scripts/consumer-smoke.sh "$stage/packs" packages/conformance/test/fixtures
```

For an offline kit, `pnpm sdk:kit "$stage/kit"` uses the same package command. Use a new destination for each build. Check the exit code and the complete inventory before copying results. Discard incomplete output. Keep application files, receipts and origins private.

## What changed

Two builds of one conformance revision produced different SHA-256 digests. The resolved dependency versions matched. The order of the workspace entries in `package.json` differed. In pnpm 10.28.0, resolving the version for `workspace:*` involves asynchronous local reads. Relying on the completion order makes a byte-for-byte comparison unreliable.

The package command selects a `beforePacking` hook only for those three builds. It orders external dependencies first and workspace dependencies second, with code-unit ordering inside each group. Export condition order is significant to Node and stays intact. The command disables package lifecycle scripts. A separate check constructs the expected manifest from the checkout, including local versions, published entry points, executable names and registry. The reviewed API lists the declaration files. Each has one matching JavaScript file. The project generator identifies its own template files.

The verifier reads each regular tar member in place and compares its complete name, mode, length and contents with the expected set. A missing file, duplicate, link, additional member or different manifest fails the build before any install. Two pack runs in separate directories must agree on every tarball digest. The kit builder, platform CI and publication build use that command. A manual `pnpm pack`, historical compatibility fixture or local benchmark does not make this check.

## What the measurement proves

The repeated packs use one trusted build of the compiled sources and one toolchain. A clean-room rebuild from a second machine is a separate check. Repetition cannot detect a compromised compiler, source, account or runner. Compare independently built artifacts and release provenance before sharing a candidate. Preserve the exact digests for signing and installation. Never accept a different archive on the strength of a JSON comparison.

After a discrepancy, quarantine both outputs. Compare the inventories, modes, order-sensitive metadata, lock inputs, tool versions and build logs in a disposable environment. Keep the prior candidate in service only if its authority checks and server versions remain valid. Rebuild from reviewed source and run all gates again. Do not rewrite a published version, existing receipt or attestation.
