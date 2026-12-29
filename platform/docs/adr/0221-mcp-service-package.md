# 0221 Hand off one independent private Worker

29 December 2026. Accepted as an optional preparation and verification path. See [the commands](../runbooks/mcp-service-package.md) and [the test record](../testing/mcp-evidence.md#private-service-packaging).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1431 | Issue a scoped request for one selected, suspended app. | Its owner needs no other application's release, storage or policy settings. |
| D1432 | Have the operator select the publisher class explicitly. | Check the assignment against the manifest and retain independent review of the eventual composition. |
| D1433 | Identify the request by its exact bytes. | Require a separate authenticated handoff of the pin. Reserialization changes it. |
| D1434 | Measure exactly five build inputs under a physical directory. | Keep pipeline metadata separate and reject unexpected files and links. |
| D1435 | Match the account, private Worker name, issuer, endpoint and version to the deployment evidence. | A substituted domain, route, tier or public preview must be reviewed again. |
| D1436 | Match the Worker bytes against the operator's build record and inventory. | The caller still authenticates provider provenance and reviews the rest of the dependency inventory. |
| D1437 | Use the controller's stable D1 identity and allow an external commitment for other stores. | Detect known storage aliases without sending raw database IDs to every reviewer. External identity equivalence requires independent verification. |
| D1438 | Share one fixed-person read eligibility function between packaging and service composition. | An isolated success does not relax combined limits, host checks or registry review. |
| D1439 | Derive the normal product release ID early. | Compare that ID with the independently staged product, regardless of siblings. |
| D1440 | Bind the subject to the request, all five original measurements and release ID. | Review decisions cannot be reused after a change to a version, whitespace or deployment setting. |
| D1441 | Require four exact, distinct control records for this subject. | Cover service isolation, current authority, redemption and recovery separately. |
| D1442 | Commit the complete control files and retain the evidence locally. | Matching digests and a pass field alone cannot authenticate a person or establish freshness. |
| D1443 | Keep the five-file intake unchanged. | The product exports no extra code, internal report, decision file or raw build record alongside the four release files and service descriptor. |
| D1444 | Write exclusively and publish the service descriptor last. | Interruptions can leave an incomplete directory. Confirm a successful exit and independent reproduction before accepting it. |
| D1445 | Verify using the independent artifact ID and every exported byte. | Neither a submitted hash nor a submitted report can replace the locally measured snapshot. |
| D1446 | Run independent TypeScript and Python calculations on identical fixture bytes. | Check the wire format, release, CycloneDX, storage and deployment identities across two implementations. |
| D1447 | Keep packaging offline and signature checks in authenticated change control and the signed target journal. | Packaging requires no secret, signing authority or live endpoint. |
| D1448 | Require signed release review, deployment validation, installation and user authorization separately. | No service package alone alters a route or grants access. |
