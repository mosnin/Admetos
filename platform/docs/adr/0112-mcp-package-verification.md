# 0112 Verify the exact package for the intended host

Branch decision, 27 December 2026. Extends [0082](0082-mcp-federation.md) and [0091](0091-mcp-worksheets.md).

The same team may have several workspace packages, hosts and server environments in circulation. A checksum next to a download detects accidental damage but does not establish that this package was built for the expected settings.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D168 | Use fixed Unix attributes, version fields, timestamps, sorted ASCII paths and stored ZIP entries in both builders. Include the host profile, version, workspace and tool surface in the packaged instructions. | This removes variation across deflate implementations and distinguishes otherwise identical client layouts. The ZIP is larger. All authority remains on the server. |
| D169 | Rebuild from a separate trusted reference using operator-selected settings and compare the exact bytes before installation. Never use the input archive to specify settings. | A different host, workspace, surface, base, issuer or modified file fails comparison. The reference release and its delivery must be trusted independently. Matching bytes alone are no evidence of publisher identity or host approval. |
| D170 | Compare the local file directly. Do not parse ZIP records, read embedded paths, extract or execute incoming contents. Reject the wrong length before reading the payload. | Time and additional memory are bounded by the trusted reference package size. Recompression, rewrapping and local edits all require a fresh build. |
| D171 | Cross-check the Python packer against the browser for every client and both surfaces. Test the complete kit separately. Never put names of input files or supplied bytes into verification results. | A single file renderer controls contents while independent packers check the final archive layout. Host-specific validation, staging OAuth and a review of the resulting permissions are still required. |

## Verification and recovery

Follow [Verify before installing](../../integrations/mcp/README.md#verify-before-installing). The [CLI](../../integrations/mcp/verify.py) uses the trusted Node renderer in a temporary directory, then the [Python archive writer](../../integrations/mcp/pack.py). The [operator page](../../integrations/mcp/console/page.mjs) uses its own embedded resources and [JSZip](../../integrations/mcp/console/archive.mjs). Only the newly built reference is parsed in packaging tests. Verification itself treats the submitted file as opaque data. The [checks](../../integrations/mcp/test/console.test.mjs) include changed bytes, changed settings and both generation paths.

Keep a controlled, independently authenticated reference revision. On mismatch, stop distribution and check the intended settings, tool versions and provenance. Reissue a clean archive under the approved release process. For a previously installed package of uncertain origin, disconnect and revoke the host credential, review the audit record and follow the [incident playbook](../runbooks/mcp.md#incident-playbook).
