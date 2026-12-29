import { it, expect } from "vitest";
import { base64url } from "jose";
import {
  canonicalJson, MCP_ACCESS_VERSION, MCP_GROUP_GRANTS_RESPONSE_BYTES, type McpGroupGrantsEnvelope,
} from "@admetos/contracts";
import { decodeMcpGroupGrants, encodeMcpGroupGrants } from "../src/mcp-wire.js";

function grant(width: number, mask: number): McpGroupGrantsEnvelope {
  return {
    v: 1, accessVersion: MCP_ACCESS_VERSION, org: { id: "org_1", slug: "acme" },
    request: "sha256:" + "a".repeat(64),
    entries: Array.from({ length: width }, (_, i) => mask & (1 << i)
      ? { scope: "drive:read", access_token: `header.${"A".repeat(900)}.signature${i}` }
      : null),
  };
}

it("round trips all twelve refusal patterns with no second encoding of the tickets", () => {
  for (const width of [2, 3]) {
    for (let mask = 0; mask < 1 << width; mask++) {
      const envelope = grant(width, mask);
      const value = encodeMcpGroupGrants(envelope);
      expect(value).toMatch(/^[a-zA-Z0-9_-]+(?:~[.a-zA-Z0-9_-]*){2,3}$/);
      const [header, ...slots] = value.split("~");
      expect(slots).toEqual(envelope.entries.map(e => e?.access_token ?? ""));
      expect(new TextDecoder().decode(base64url.decode(header!))).not.toContain("header.");
      expect(decodeMcpGroupGrants(value)).toEqual(envelope);
      expect(encodeMcpGroupGrants(decodeMcpGroupGrants(value))).toBe(value);
      if (mask) expect(value.length).toBeLessThan(base64url.encode(canonicalJson(envelope)).length);
    }
  }
});

it("fits maximum ASCII scopes and tokens with an escaped organization identifier", () => {
  const envelope = grant(3, 7);
  envelope.org.id = "\u0001".repeat(256);
  for (const [i, e] of envelope.entries.entries()) {
    e!.scope = "a".repeat(2048);
    e!.access_token = "a.".repeat(2) + "b".repeat(16379) + i;
  }
  const value = encodeMcpGroupGrants(envelope);
  const wire = JSON.stringify({ access_token: value, token_type: "N_A", scope: "", expires_in: 60,
    expires_at: 1800000000, issued_token_type: "urn:admetos:params:oauth:token-type:mcp-group-grants" });
  expect(wire.length).toBeLessThan(MCP_GROUP_GRANTS_RESPONSE_BYTES);
  expect(decodeMcpGroupGrants(value)).toEqual(envelope);
  envelope.entries[0]!.access_token += "a";
  expect(() => encodeMcpGroupGrants(envelope)).toThrow();
});

it("refuses missing and extra slots, noncanonical metadata, unexpected tickets and duplicate tokens", () => {
  const value = encodeMcpGroupGrants(grant(3, 5));
  const [header, a, empty, b] = value.split("~");
  const raw = new TextDecoder().decode(base64url.decode(header!));
  const data = JSON.parse(raw);
  const replace = (s: string) => [base64url.encode(s), a, empty, b].join("~");
  for (const changed of [
    "", "~", value + "~", value + "~a.b.c", value + ".x", value + "\n",
    [header, a, b].join("~"), [header, a, "", a].join("~"), [header, a, "", ""].join("~"),
    [header, a, a, b].join("~"), [header, a, b, ""].join("~"), [header, "", "", b].join("~"),
    [header + "=", a, empty, b].join("~"), replace(" " + raw), replace("\ufeff" + raw),
    replace(raw.replace("{", '{"v":1,')), replace(canonicalJson({ ...data, extra: true })),
    replace(canonicalJson({ ...data, entries: [data.entries[0], null] })),
    replace(canonicalJson({ ...data, entries: [data.entries[0], null, { access_token: b }] })),
    "a".repeat(MCP_GROUP_GRANTS_RESPONSE_BYTES + 1), "~".repeat(30_000),
  ]) expect(() => decodeMcpGroupGrants(changed)).toThrow();
});
