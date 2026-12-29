// Call with the public, validated result of defineApp at build time.
// Do not pass a service, credential, request or untrusted module.
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";

function expect(value) {
  if (!value) throw new TypeError("Invalid checked application contract");
}

/** Export the complete public declarations and the local binding flags.
 * Review the result alongside the Rust handlers. The returned digest is
 * for change detection. Pin approved bytes independently at build time.
 */
export function nativeContract(app) {
  const { manifest, catalog, tools } = app;
  expect(manifest?.manifestVersion === 1 && Array.isArray(manifest.mcp?.tools) && Array.isArray(catalog));
  const names = Object.keys(tools).sort();
  expect(names.length && names.length <= 500 && names.length === catalog.length && names.length === manifest.mcp.tools.length);
  const handlers = names.map((name, i) => {
    expect(catalog[i].name === name && manifest.mcp.tools[i].name === name);
    const def = tools[name];
    for (const k of ["agents", "acceptsIfMatch"]) {
      expect(def[k] === undefined || typeof def[k] === "boolean");
    }
    expect(def.keyArgument === undefined || typeof def.keyArgument === "string");
    expect(Array.isArray(def.scopes));
    return { name, scopes: def.scopes, agents: def.agents ?? false,
      keyArgument: def.keyArgument ?? null, acceptsIfMatch: def.acceptsIfMatch ?? false };
  });
  const bytes = Buffer.from(JSON.stringify({ contractVersion: 1, manifest, catalog, handlers }, null, 2) + "\n");
  expect(bytes.length <= 512 * 1024);
  return { bytes, digest: "sha256:" + createHash("sha256").update(bytes).digest("hex") };
}
