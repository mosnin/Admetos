# Rust preview release tools

Run from `platform` in a trusted checkout. The [Rust guide](../../docs/sdk/rust/README.md) explains the decisions and current limitations. [Verification](../../rust/checks/README.md) covers dependencies and the installed-consumer exercises.

## Check a change

```sh
python3 -IBS scripts/rust-reader/edition.py
bash scripts/sdk-rust/review.sh --targets
python3 -IBS scripts/sdk-rust/consumer/check.py .
```

With an approved cache and the three cross-build targets installed, the second command runs offline. It compares both Cargo workspaces, public declarations, compiled layer boundaries, example outcomes, platform vectors and the first-read tutorial. Omit `--targets` for a host-only check. Repeat in separate target directories with both reviewed compilers.

The [independent consumer check](consumer/README.md) runs the resulting Queue Watch product in a separate test crate. It exercises the exact documented Rust host and an MCP caller, verifies the person-only policy, and checks absence, withdrawal, capacity and drain. The test fixture lives outside the source kit. Pass an authenticated extracted `platform` path in place of `.` to check the kit with the same consumer.

Build the matching platform packages, then run `node rust/checks/registry.mjs` to compare their reserved application IDs with the Rust input. A separate check compares the installed kit. Preserve the evidence for each release line separately.

## Prepare an internal source kit

Authenticate the checkout and use an existing private output directory outside it. [The source packer](pack.py) reads the current commit. It selects the reference line from the committed application package, checks the two matching Git trees for contracts and schemas, identifies the native files by reviewed list and digest, and includes the explicitly named decisions, guides and consumer tools. Local caches, application code outside that selection and build outputs stay out. The program never publishes or installs a package.

```sh
set -eu
umask 077
out="$(mktemp -d)"
python3 -IBS scripts/sdk-rust/pack.py --write "$out"
python3 -IBS scripts/sdk-rust/pack.py --verify "$out"/*.zip
```

The archive uses sorted paths, stored bytes, fixed timestamps and regular files. Verification reconstructs the expected bytes from the authenticated commit without unpacking or executing the candidate archive. Distribute the outer digest through a trusted channel. An internal checksum alone cannot establish origin.

Before accepting an update, inspect the diff and both application reference trees, recheck the exact native list and any additional documents, build twice, compare the complete archives and run the examples from a fresh extraction. Build [the offline handbook](../rust-reader/README.md) against the same source. Leave the prior release available for comparison and rollback. Publishable licensing, provenance and deployment authorization require separate review.
