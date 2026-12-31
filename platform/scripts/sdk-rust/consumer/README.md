# Queue Watch as an independent Rust consumer

This check asks a product question. Does the first-read tutorial behave as declared after another application links the resulting crate?

Run from `platform` in a trusted checkout with Python 3.11 or newer, an approved Cargo cache, Rust, rustfmt and Clippy. Use separate target directories for each compiler. The checker compiles trusted source and examples. Run it in isolation, with a private temporary directory and no credentials.

```sh
python3 -IBS scripts/sdk-rust/consumer/check.py .
```

To check a separately authenticated native kit, replace `.` with the path to its extracted `platform` directory. The harness is kept outside the kit. Both 1.27 lines use the same harness. An application team can keep its own acceptance tests beside its release inputs and rerun them before accepting an SDK change.

## What crosses the boundary

1. The kit's tutorial builds Queue Watch in a temporary directory from the documented product and host functions. It verifies the independently pinned digest, tests an obsolete pin and keeps the original lock.
2. A separate test crate depends on the resulting product and the SDK through their public interfaces. Cargo resolves metadata offline. The runner compares every registry package, version and checksum against the starter lock. The synthetic issuer needs the same randomness feature as the SDK's own test suite. This adds three explicitly checked dependency edges that must match the SDK workspace lock. Only the new local test package may be added. The product lock stays unchanged.
3. [The consumer](queue.rs) imports the documented host functions and calls the resulting backend. It borrows the SDK's synthetic issuer and in-memory owner only as test fixtures. The temporary issuer never leaves the process. Neither fixture is a product dependency.

| Scenario | Observable result | Owner behavior |
|---|---|---|
| A person reads an assigned task and the product withdraws access | The Rust host returns the same version as the MCP projection. Both then refuse. | Two successful loads. Neither withdrawn call loads data. |
| A signed agent tries a person-only app | A separate test verifier confirms the credential. The app refuses that broader verifier and rejects both calls with its own configuration. | Neither call opens a transaction. |
| A task is absent and enrollment is then removed | Only the enrolled caller can observe absence. | Two completed lookups. Neither later call loads data. |
| The owner returns a Job Desk state outside Queue Watch's declared set | Neither caller receives the unexpected value. | Both transactions load the row. Neither completes successfully. |
| Two existing operations hold the task budget | Both paths report capacity. A subsequent read succeeds after release. | No lookup during the hold. All counters drain. |

The fixture has one exclusive borrower and a synthetic clock. Its checks cover application wiring and the declared boundary. A real product must supply its own transaction, current enrollment, issuer controls, expiry, revocation, cancellation and rollback. Keep signing code, sample enrollment and test trust roots out of the product.

When the example changes, review the contract independently before changing the expected digest. Keep both acceptance and refusal cases. Resolve any change to the locked graph in the application review before adjusting the test inputs.
