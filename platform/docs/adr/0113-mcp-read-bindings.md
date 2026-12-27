# 0113 Bind reviewed reads to product code

Branch decision, 27 December 2026. Extends [0102](0102-mcp-pilot.md) and [0109](0109-mcp-read-list.md).

A legacy product can have hundreds of declared tools. Preparing a small read pilot previously required restating each new access decision in application code to produce its first listing. The worksheet, the handler and the registration could diverge. The product already owns the implementation and the live record checks. The owner reviewing the manifest decides the permission floor.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D172 | Bind the exact local tool name to a typed input, output and implementation. Construct policy exclusively from the reviewed declaration. | The author writes one schema and one handler. Dotted local names remain intact. Renames require an explicit review. |
| D173 | Check the full source and worksheet before building the provisional listing. Return only the listing and review metadata. | An edit to an extension field also invalidates a draft. The operator must submit the exact selection again with the independent listing check before retaining a candidate. |
| D174 | Use the same read predicate, manifest checks and closed schema compiler at both ends. Default missing output trust to untrusted. | Startup rejects missing or extra names, absent grants, mixed or spending scopes, secret access, mutations and missing policy arguments. Changes to the allowed scope vocabulary require review. |
| D175 | Keep read implementations local to one SDK instance and require own enumerable data properties. | A copied value, inherited member, getter or arbitrary object cannot stand in for a registered implementation. Use one resolved SDK version. This is an integration guard. Product code must be trusted. |
| D176 | Rebind from the candidate and repeat signed discovery. Retain the ordinary per-request verifier, authorization callback and product row checks. | The worksheet and provisional selection stay out of production. Listing equality alone provides no assurance about implementation semantics, resource access or spending. |

## Verification and recovery

[Bind a reviewed read](../specs/mcp-product-guide.md#bind-a-reviewed-read) gives the build and runtime sequence. The [CI tests](../../packages/conformance/test/mcp-pilot.test.ts) compare the digest with signed fixture discovery for a person and an agent. The [SDK tests](../../packages/sdk/test/mcp.test.ts) execute a reviewed read through the signed call path and revoke access between calls. They also cover the exact registry shape, unsupported policy classes and an input naming a missing field.

On drift, keep the current route unchanged. Rebuild from the reviewed inputs and inspect the complete listing and deferred names. Disable a deployed route with the reviewed transport control if the implementation no longer matches. Revise installations and credentials separately where appropriate. Never fall back to exposing the original unrestricted endpoint.
