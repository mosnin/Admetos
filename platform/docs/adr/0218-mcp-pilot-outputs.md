# 0218 Make the output default explicit on a fixed read pilot

29 December 2026. Accepted for new fixed read pilots. See [pilot preparation](../specs/mcp-product-guide.md#prepare-a-fixed-ticket-pilot) and [checks](../testing/mcp-evidence.md#pilot-output-labels).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1399 | Keep explicit `output: "untrusted"` mandatory in a group of independent services. | A recipient can review the decision without reconstructing SDK defaults. An unlabeled service still fails. |
| D1400 | Emit a missing untrusted label during an explicit `fixed-single-use` pilot. | This records the existing SDK treatment of the result in the proposed declaration. |
| D1401 | Reject a selected trusted read before projection. | A change in trust requires an independent review of the source. |
| D1402 | Limit the transformation to a selected strict subset of a legacy product. | Avoid edits to registered manifests and full adoption outputs. |
| D1403 | Preserve every explicitly declared label, extension, target and reviewed access decision. | Keep separate evidence for authority, product code and result handling. |
| D1404 | Use the same selection code in listing preparation and candidate generation. | A binding can be previewed without calling a handler or committing a proposal. |
| D1405 | Report the names given an explicit label in original declaration order. | The reviewer can reconcile changes even with reordered CLI or handler inputs. |
| D1406 | Retain the full source digest independently from the new candidate. | Different prior declarations can yield identical proposals. The worksheet stays bound to the original. |
| D1407 | Require fresh review of affected candidates, signatures and deployment evidence. | Changing canonical bytes can invalidate an earlier approval or pin. |
| D1408 | Verify both missing and explicit labels through staging, composition and independent verification. | A successful single service review cannot establish that the whole set is admissible. |
