import { expect, it } from "vitest";
import {
  AGENT_AUTHORITY_APP, MCP_ACCESS_KEY_CLIENT, MCP_STATELESS_VERSION, RECEIPT_ID_HEADER, type AgentTokenClaims,
  mcpCallDigest, mcpDigest, mcpFixedReadProof,
} from "@admetos/contracts";
import { authorizeMcpRequest, checkMcpPermit } from "../src/mcp-authorization.js";
import { statelessParams } from "../src/mcp-wire.js";

declare const process: { env: Record<string, string | undefined> };

const url = "https://notes.example.org/mcp";
const nonce = "ab7adb95-14c3-416b-ad17-b19cb5879548";
const tool = "note.get";
const args = { id: "sample", values: [true, null, "é · 旅行"], top: 3 };
const receipt = "test-1";
const params = statelessParams({ name: tool, arguments: args });
const wire = (patch: object = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params, ...patch });
function request(body: string, headers = {}) {
  return new Request(url, { method: "POST", headers: {
    "content-type": "application/json", "mcp-protocol-version": MCP_STATELESS_VERSION,
    "mcp-name": tool, "mcp-method": "tools/call", [RECEIPT_ID_HEADER]: receipt, ...headers,
  }, body });
}
async function cap() {
  return { purpose: "call", tool, v: 1, effect: "read", destination: await mcpDigest(url),
    authority: await mcpDigest("private"), request: await mcpCallDigest(params, receipt),
    fixedInput: (await mcpFixedReadProof(nonce, "notes", tool, args))! };
}

it("requires the unambiguous gateway representation before the product adapter reads the same body", async () => {
  const permit = await cap();
  const normal = request(wire());
  expect(await checkMcpPermit(permit, normal)).toEqual(permit);
  expect(await normal.json()).toMatchObject({ params });
  for (const changed of [
    wire({ id: null }), wire({ id: "1" }), wire({ id: 0 }), wire({ id: undefined }), wire({ method: "server/discover" }),
    wire({ extra: 1 }), wire().replace('"top":3', '"top":2,"top":3'), wire().replace('"top":3', '"top":3.0'),
    wire().replace('"top":3', '"top":3.00000000000000001'), wire().replace("é", "\\u00e9"), " " + wire(), " ".repeat(16384) + wire(),
  ]) await expect(checkMcpPermit(permit, request(changed))).rejects.toThrow();
  for (const k of ["mcp-name", "mcp-method", "mcp-protocol-version", RECEIPT_ID_HEADER]) {
    const r = request(wire());
    r.headers.delete(k);
    await expect(checkMcpPermit(permit, r)).rejects.toThrow();
  }
  // Reordering object members preserves meaning. Reordering the nested
  // array (even with a new signed request) must invalidate the approval.
  for (const reverse of [false, true]) {
    const p = statelessParams({ name: tool, arguments: { top: 3, values: reverse ? [...args.values].reverse() : args.values, id: args.id } });
    const grant = { ...permit, request: await mcpCallDigest(p, receipt) };
    const test = checkMcpPermit(grant, request(wire({ params: p })));
    if (reverse) await expect(test).rejects.toThrow();
    else expect(await test).toEqual(permit);
  }
});

// Enumerate the joint decision on already signature-verified inputs. Each
// independently variable part of the call gets its OWN valid signature
// digest. A different current receipt or object is valid for normal reads.
it("intersects principal, destination, original argument approval and current signed request", async () => {
  const base = await cap();
  const otherArgs = { ...args, top: 4 };
  const changed = (await mcpFixedReadProof(nonce, "notes", tool, otherArgs))!;
  const iat = Math.floor(Date.now() / 1000);
  let observations = "";
  for (let mask = 0; mask < 4096; mask++) {
    const bit = (n: number) => Boolean(mask & (1 << n));
    const input = bit(0) ? otherArgs : args;
    const target = bit(1) ? changed : base.fixedInput;
    const p = statelessParams({ name: tool, arguments: input, ...(bit(2) ? { _meta: { extra: "test" } } : {}) });
    const verified = { ...base, fixedInput: bit(3) ? { ...target, nonce: nonce.replace("ab", "cd") } : target,
      effect: bit(4) ? "write" : "read",
      request: await mcpCallDigest(p, bit(5) ? "test-2" : receipt) };
    const claims = {
      iss: "https://accounts.example.org", sub: "viewer", jti: "test-grant",
      iat, exp: iat + (bit(6) ? 61 : 60), scope: "context:read",
      org: { id: "org_test", name: "Test", slug: "test", role: "member" as const },
      client_id: bit(7) ? "another" : MCP_ACCESS_KEY_CLIENT,
      aud: "urn:admetos:app:" + (bit(8) ? "files" : "notes"),
    };
    const r = request(wire({ params: p, ...(bit(9) ? { x: "hidden" } : {}) }), {
      [RECEIPT_ID_HEADER]: bit(10) ? "test-2" : receipt,
      "mcp-protocol-version": bit(11) ? "2025-11-25" : MCP_STATELESS_VERSION,
    });
    const accepted = await authorizeMcpRequest(verified, r, claims).then(() => true, () => false);
    const expected = bit(0) === bit(1) && bit(5) === bit(10) && ![2, 3, 4, 6, 7, 8, 9, 11].some(bit);
    if (accepted !== expected) throw Error("Incorrect product admission at " + mask);
    observations += accepted ? "1" : "0";
  }
  expect(observations.split("1")).toHaveLength(5);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_FIXED_INPUTS " + JSON.stringify({ observations }));
}, 30000);

it.each([false, true])("accepts only a matching Govern proof and endpoint identity with oncePerTool=%s", async once => {
  const base = await cap();
  const iat = Math.floor(Date.now() / 1000);
  let observations = "";
  const subject = {
    iss: "https://accounts.example.org", sub: "agent:agt_sample01", jti: once ? "X".repeat(32) : "test-agent",
    iat, exp: iat + 60, scope: "context:read", client_id: "govern-current", app: AGENT_AUTHORITY_APP,
    org: { id: "org_test", name: "Test", slug: "test", role: "agent" as const },
    agent: { id: "agt_sample01", name: "sample" }, aud: "urn:admetos:app:notes",
  };
  const size = once ? 8192 : 4096;
  for (let mask = 0; mask < size; mask++) {
    const changed = (bit: number) => (mask & 2 ** bit) !== 0;
    const data = {
      ...subject,
      ...(changed(1) && { client_id: MCP_ACCESS_KEY_CLIENT }),
      ...(changed(2) && { sub: "agent:agt_sample02" }),
      ...(changed(3) && { app: "other" }),
      ...(changed(4) && { org: { ...subject.org, role: "member" } }),
      ...(changed(5) && { aud: "urn:admetos:app:files" }),
      ...(changed(6) && { exp: iat + 61 }),
      ...(changed(7) && { act: { sub: "user" } }),
      ...(changed(12) && { jti: "X".repeat(31) }),
    } as AgentTokenClaims;
    const permit = { ...base, ...(changed(8) !== once && { singleUse: true }),
      ...(changed(9) && { fixedInput: undefined }) };
    const body = changed(10) ? wire({ params: { ...params, arguments: { ...args, top: 4 } } }) : wire();
    const r = request(body, { [RECEIPT_ID_HEADER]: changed(11) ? "other" : receipt });
    const accepted = await authorizeMcpRequest(permit, r, data, undefined, changed(0) ? undefined : once ? "once" : true)
      .then(() => true, () => false);
    // No marker and no input proof is the separate, ordinary agent path.
    // It is never an exact grant, even with an otherwise identical request.
    const exact = accepted && !!permit.fixedInput;
    if (exact !== (mask === 0)) throw Error("Incorrect agent proof at " + mask);
    if (!changed(0) && changed(9) && accepted) throw Error("Accepted a marker without an input proof");
    observations += exact ? "1" : "0";
  }
  for (const invalid of [false, null, {}, "true", 1]) {
    await expect(authorizeMcpRequest(base, request(wire()), subject, undefined, invalid)).rejects.toThrow();
  }
  await expect(authorizeMcpRequest(base, request(wire()), subject, undefined, "once")).rejects.toThrow();
  await expect(authorizeMcpRequest({ ...base, singleUse: true }, request(wire()), subject, undefined, true)).rejects.toThrow();
  if (process.env.MCP_EVIDENCE === "1") {
    console.log((once ? "MCP_AGENT_ONCE_INPUTS " : "MCP_AGENT_INPUTS ") + JSON.stringify({ observations }));
  }
}, 30_000);
