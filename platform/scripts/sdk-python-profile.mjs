// Export only the data needed for a Python client profile. Reuse the
// installed schema generator rather than restating Zod's wire projection.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import * as c from "../packages/contracts/dist/index.js";
const path = new URL("../python/src/admetos_agent/_profile.json", import.meta.url);
const load = createRequire(new URL("../packages/contracts/package.json", import.meta.url));
const z = load("zod");
const schema = (value) => z.toJSONSchema(value);
const profile = {
  profileVersion: 1,
  packageVersion: JSON.parse(readFileSync(new URL("../packages/sdk/package.json", import.meta.url), "utf8")).version.replace(/-rc\.(\d+)$/, "rc$1"),
  issuer: c.ADMETOS_ISSUER, origin: c.MCP_ORIGIN, authority: c.AGENT_AUTHORITY_APP,
  audience: c.MCP_AUDIENCE, maxLifetime: c.AGENT_TOKEN_TTL_SECONDS,
  scopes: Object.keys(c.SCOPES).filter(s => !c.PERSON_SCOPES.includes(s)).sort(),
  version: c.MCP_PROTOCOL_VERSIONS[0],
  meta: {
    key: c.IDEMPOTENCY_META, error: c.MCP_TOOL_ERROR_META, scopes: c.MCP_TOOL_SCOPES_META,
    pending: c.PENDING_APPROVAL_META, uncertain: c.INDETERMINATE_META,
    input: c.UNTRUSTED_INPUT_META, output: c.UNTRUSTED_OUTPUT_META,
  },
  patterns: [c.ObjectUrn, c.OperationKey, c.PreparedOperationKey, c.Sha256Ref, c.TeamId, c.TraceId, c.ToolName]
    .map(contract => schema(contract).pattern),
  receipt: schema(c.RecordReceipt), pending: schema(c.PendingApproval),
};
function complete(object) {
  if (object && typeof object === "object") return Object.values(object).forEach(complete);
  assert.notEqual(object, undefined);
}
complete(profile);
const text = JSON.stringify(profile, null, 2) + "\n";
if (process.argv[2] === "--write") writeFileSync(path, text);
else assert.equal(readFileSync(path, "utf8"), text, "Python contract profile drifted");
console.log("Checked the Python agent profile against generated schemas and wire identifiers.");
