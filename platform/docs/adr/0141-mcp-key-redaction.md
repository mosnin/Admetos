# 0141 Keep personal gateway keys out of product output and diagnostics

Branch decision, 27 December 2026. Extends [key redemption](0059-mcp-access-keys.md), [trace redaction](0029-observable-traces.md) and [the output scrubber](0075-scrubbing-what-agents-send.md).

Accounts issues a key with a fixed personal prefix and 40 base62 characters. That format permits an all-letter body. No product should issue this credential. A person could include its text in a record or an application error, even though the gateway trades the key at Accounts before delegation.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D323 | Share the key prefix and length between minting, recognition and the central credential vocabulary. Check Python and TypeScript vocabulary parity in the signed integration test. | New credentials need one explicit review. Treating anything with a known prefix conservatively in diagnostics can obscure a harmless identifier. |
| D324 | Recognize the complete literal key shape anywhere, including an all-letter body. Apply this pass before the product credential exception. Discard output fields with a sensitive name. | An approved issuer of another credential cannot emit a personal gateway key. Matching the exact shape is bounded and may redact a coincidentally identical string. |
| D325 | Cover console JSON before fan-out, log drains before nested truncation, and trace attribute values and decoded URL path segments. On a matching line, parse only the serialization already made and drop sensitive field names. | The common path avoids extra JSON parsing. Logging still requires a positive field list and excludes credentials, arguments and returned content at the source. |
| D326 | Verify embedded, repeated, letter-only, digit-only and mixed bodies, the credential output exception, nested values across a length cap and path decoding. Keep authentication case-sensitive. | Detection of a string never establishes that it is an active secret. Redaction cannot determine every private field or replace key rotation and incident response. |

See [format and prefix](../../packages/contracts/src/tokens.ts), [scrubbing](../../packages/contracts/src/scrub.ts), [tool output tests](../../packages/contracts/test/scrub.test.ts), [log tests](../../packages/sdk/test/logs.test.ts) and [trace tests](../../packages/sdk/test/spans.test.ts). If exposure is suspected, revoke the key and follow [the incident playbook](../runbooks/mcp.md#incident-playbook). Inspect access logs under the incident policy without copying credentials into tickets.
