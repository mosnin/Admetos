# 0158 Exercise every read pilot role in two workspaces on the same service

Branch decision, 28 December 2026. Builds on [signed read checks](0123-mcp-pilot-reads.md). See the [fixture](../specs/mcp-product-guide.md#check-two-workspaces-on-one-handler) and [evidence](../testing/mcp-evidence.md#pilot-isolation).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D469 | Add an opt-in, strict two-workspace check to the conformance package. Use it in the generated starter. | A single read result can be correct even when a lookup omits the workspace. Existing one-workspace fixtures remain valid for their original narrower claim. |
| D470 | Require cases for every declared tool and authorized person role plus every authorized agent. Check the entire input before setup. | One person case cannot attest to behavior for another role. At the 500-tool catalog ceiling up to 2,000 cases may be needed. |
| D471 | Keep the same subject ID, role, tool, scopes and arguments across the two workspaces. Use distinct fixed local workspaces. | A handler that keys access only by subject, name or record ID should see conflicting expectations. Test grants are local to the fixture. |
| D472 | Require a distinct second record or explicit denial. Reject identical expected structured outputs even with different tags. | The example must distinguish tenants. Choose distinctive synthetic data. An empty result in both workspaces cannot demonstrate separation. |
| D473 | Sign a fresh, exact read grant for every attempt. Keep each token ID private to the local execution check. | Entry counts can be checked independently when calls overlap. No bearer, login, external issuer or user-supplied key is necessary. |
| D474 | Warm the service in each workspace. Start both reads together, revoke the primary and start both again in reverse order. | A cached record or ACL can affect either direction. Concurrent issuance tests one schedule. Scheduling inside the data store is implementation-dependent. |
| D475 | Require continued correct behavior in the second workspace after revocation. | Invalidating every connection indiscriminately can conceal a missing tenant boundary and cause an outage for other tenants. |
| D476 | Verify exact structured data, text, optional entity tag, tenant of handler entry and absence of entry on denial. | An error, missing row, invalid argument or failure inside the handler cannot substitute for denial at the authorization port. |
| D477 | Keep approved declarations and product-level listing digests bound to the observed run. Emit only counts and bounded classifications in addition to those review identifiers. | Operators need to join discovery and execution evidence. Arguments, values, subject IDs, tokens, exceptions and record versions stay out of the report. |
| D478 | Test the harness against Collab’s real catalog, projections and migrated local tables, with synthetic membership and colliding IDs. | A minimal example validates the harness. An actual product checks tenant-qualified lookups and output filters. Local tests cannot attest to deployed grants or storage. |
| D479 | Keep a passing report explicitly unapproved. Require owner review, real permission and data tests and a deployment decision. | Synthetic permissions and reference handlers can establish mechanical compatibility only. Never derive an authority assignment from a passing fixture. |

## Claims and limits

For one role and tool, let A and B be the independently known responses to the same input in separate workspaces. A must be an allowed result. B must be a different allowed result or the exact SDK authorization denial. Require A, an optional denied object in A, B, the concurrent pair (A, B), a completed revocation of A, then the concurrent pair (B, denied A). The paired grants are signed before either request starts. All observations in a case use one product instance. Each case starts with a fresh factory call.

With an allowed B, the run has five expected handler entries and one denial. With a denied B, it has two expected entries and four denials. A separate denied object adds one denial in either case. Denial in B throughout establishes no positive availability there. For apps in both workspaces, prefer distinct positive data and check both revocation directions in the product’s own integration tests.

The fixture does not revoke an in-flight action, mint production identities, control the scheduler, establish all possible interleavings or assert anything about apps outside its exact inputs. Follow [release review](../specs/mcp-product-guide.md#6-mount-approve-and-verify) before enabling a route.
