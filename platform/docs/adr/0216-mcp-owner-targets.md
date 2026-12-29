# 0216 Bind independently operated private Workers

29 December 2026. Accepted for offline review. See the [operator and owner workflow](../runbooks/mcp-owner-targets.md) and [synthetic checks](../testing/mcp-evidence.md#independent-service-targets).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1363 | Give independent products a direct private service binding. | Keep backend code and its authorization in the product's own deployment. Every gateway call avoids an additional proxy. |
| D1364 | Constrain this profile to fixed, one-time person reads with untrusted output. | The existing composer, issuer and product SDK can check one contract. Other effects and principals need their own review. |
| D1365 | Share the 12-service and 64-tool limit across managed and independent additions. | Bound intake and the combination of selected reads. Credential and provider limits may be lower. |
| D1366 | Stage owner services after any managed additions. | Every independent team gets exactly the same complete baseline. Changing that baseline invalidates the owner proposal. |
| D1367 | Derive each service name from the operator's gateway name and the app ID. | Control routing independently of the submission. Owners must provision an account-local service under that name. |
| D1368 | Preserve the exact endpoint path and require a distinct product host. | Existing apps can use nested mounts. No independent endpoint can alias another service, policy host or client origin. |
| D1369 | Require an explicit operator pin for each publisher class. | Existing first-party and independent registrations keep their real status. Verify every first-party claim out of band. |
| D1370 | Accept exactly five bounded regular files per selected app. | A finite input format admits no install hooks, templates, dependencies or owner-selected traversal. Keep the snapshot immutable. |
| D1371 | Read the Worker as opaque bytes and verify its SHA-256 against the file component in the owner's CycloneDX 1.6 document. | A claimed build cannot substitute different bytes. Full dependency and runtime checks still belong to owner CI. |
| D1372 | Pin service account, version ID, issuer, product endpoint, exposure settings and deployment metadata. | A service name is mutable. Confirm the exact deployed version and private consumers before allowing traffic. |
| D1373 | Commit the authoritative store and redemption store by stable resource identifier. | Detect unintended sharing between products or tiers. A reviewer must check aliases and canonical provider identities. |
| D1374 | Require distinct evidence records for private service operation, actual authorization, redemption and recovery. | Four distinct checks are visible to the reviewer. Digests alone cannot certify the claims or their freshness. |
| D1375 | Cover every submitted byte and file length in a separate artifact ID, including the inactive services. | Even whitespace drift triggers artifact review. The operator must retain an authenticated independent pin. |
| D1376 | Require both artifact and service composition review. | File identity and authority changes are different decisions. Changing only the implementation still requires a new target and build. |
| D1377 | Run the actual registry, route, release and listing checks for independent products. | Reuse the platform contracts and the checked transport. No owner-supplied executable code runs in this step. |
| D1378 | Reuse the production activation calculation and omit both route and binding on suspension. | The complete registry survives for review and recovery. A stale caller outside the gateway needs separate containment. |
| D1379 | Emit a binding descriptor and reviewed registration for independent services. | Only the owner controls their deployment. The platform cannot accidentally deploy an invented local configuration. |
| D1380 | Require independent pins in standalone preflight, including for suspended owners. | Reject missing or shadowed descriptors, another gateway consumer or a redirected service binding within the supplied tree. |
| D1381 | Exclude the owner module, owner inventory and owner registration files from the isolated compiler workspace. | Only the normalized descriptor, registry and platform inputs are needed to build the gateway. |
| D1382 | Represent the independent products as services in the platform inventory. | Pin owner materials separately and link the gateway only to active services. Local file counts remain comparable. |
| D1383 | Include independent services in target identity, comparison and active release evidence. | Rollout reports changed artifacts and moved storage separately. Admission still depends on current signed decisions. |
| D1384 | Exercise both publisher classes, nested paths, distinct tools, suspension and mixed profile composition. | Enforce offline identity and review invariants. Validate behavior separately with a trusted synthetic application and real owner trials. |
