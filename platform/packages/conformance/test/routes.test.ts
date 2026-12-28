import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewManifestRoutes } from "../src/review.js";
import { runCli } from "../src/run.js";

function sample() {
  const origin = "https://desk.example";
  return {
    manifestVersion: 1, id: "desk", name: "Desk", description: "Private desk", homepage: origin,
    publisher: { name: "Example", url: origin }, auth: {
      redirectUris: [origin + "/cb", origin + "/other"],
      postLogoutRedirectUris: [origin + "/out"], backchannelLogoutUri: origin + "/logout",
      native: { redirectUris: ["http://127.0.0.1/cb"] },
      scopes: ["openid", "events:subscribe", "events:publish"],
    },
    mcp: { url: origin + "/mcp" },
    events: {
      publishes: [{ type: "com.admetos.desk.task.created", schema: origin + "/schema" }],
      subscribes: [
        { filter: "com.admetos.accounts.*", endpoint: origin + "/member" },
        { filter: "com.admetos.operate.task.*", endpoint: origin + "/task" },
      ],
    },
    objects: [{ kind: "task", is: "work", url: origin + "/t/{id}" }],
    opens: [{ label: "View", types: ["text/plain"], url: origin + "/open?urn={urn}" }],
    links: [{ pattern: "private-*" }], onboarding: { intentUrl: origin + "/join" },
  };
}
const original = JSON.stringify(sample());

describe("local route review", () => {
  it("records every destination without disclosing paths, hosts, patterns or queries", async () => {
    const candidate = original.replaceAll("desk.example", "www.desk.example")
      .replace("127.0.0.1", "[::1]").replace("private-*", "private-2-*");
    const result = await reviewManifestRoutes(original, candidate);
    expect(result.status).toBe("changed");
    expect(result.changes.map(c => c.field)).toEqual([
      "homepage", "publisher.url", "auth.redirectUris", "auth.postLogoutRedirectUris",
      "auth.backchannelLogoutUri", "auth.native.redirectUris", "mcp.url", "events.subscribes.endpoint",
      "events.publishes.schema", "objects.url", "opens.url", "links.pattern", "onboarding.intentUrl",
    ]);
    for (const c of result.changes) {
      expect(c.authoritiesChanged).toBe(c.field !== "links.pattern");
      expect(c.added).toBe(c.removed);
      expect(c.added).toBeGreaterThan(0);
    }
    expect(JSON.stringify(result)).not.toMatch(/example|private-|127\.0|\/member|urn=/);
  });

  it("distinguishes exact spellings, multiplicity, order, and association with a subscriber", async () => {
    const candidate = sample();
    candidate.auth.redirectUris.reverse();
    candidate.auth.postLogoutRedirectUris.push(candidate.auth.postLogoutRedirectUris[0]!);
    candidate.mcp.url += "?private-test";
    candidate.publisher.url += ":443";
    const [a, b] = candidate.events.subscribes;
    [a!.endpoint, b!.endpoint] = [b!.endpoint, a!.endpoint];
    const report = await reviewManifestRoutes(original, JSON.stringify(candidate));
    expect(report.changes).toEqual([
      { field: "publisher.url", removed: 1, added: 1, reorderedOnly: false, authoritiesChanged: true },
      { field: "auth.redirectUris", removed: 0, added: 0, reorderedOnly: true, authoritiesChanged: false },
      { field: "auth.postLogoutRedirectUris", removed: 0, added: 1, reorderedOnly: false, authoritiesChanged: false },
      { field: "mcp.url", removed: 1, added: 1, reorderedOnly: false, authoritiesChanged: false },
      { field: "events.subscribes.endpoint", removed: 2, added: 2, reorderedOnly: false, authoritiesChanged: false },
    ]);
    expect(JSON.stringify(report)).not.toContain("private-test");
  });

  it("works without MCP and does not label permission changes as route changes", async () => {
    const { mcp: _mcp, ...app } = sample();
    const raw = JSON.stringify(app);
    expect((await reviewManifestRoutes(original, raw)).changes).toMatchObject([{ field: "mcp.url", removed: 1 }]);
    app.auth.scopes.push("profile");
    const changed = await reviewManifestRoutes(raw, JSON.stringify(app));
    expect(changed.baselineDigest).not.toBe(changed.candidateDigest);
    expect(changed).toMatchObject({ status: "unchanged", changes: [] });
    const same = await reviewManifestRoutes(raw, JSON.stringify(JSON.parse(raw), null, 2));
    expect(same.baselineDigest).toBe(same.candidateDigest);
  });

  it("rejects unknown or repeated fields, malformed UTF-8 input at the CLI, unrelated apps and oversized documents", async () => {
    for (const text of [
      original.replace('"auth":', '"auth":{},"auth":'),
      original.replace('"native":', '"typo":42,"native":'), original.replaceAll("desk", "other"),
      "{private-input", original + " ".repeat(65536),
    ]) {
      await expect(reviewManifestRoutes(original, text)).rejects.toThrow(/^(Expected the same application|Expected a complete, valid manifest document)$/);
    }
    const dir = await mkdtemp(join(tmpdir(), "adm-routes-"));
    const a = join(dir, "a.json"), b = join(dir, "b.json");
    const log: string[] = [];
    const output = (s: string) => { log.push(s); };
    let fetches = 0;
    const opts = { out: output, err: output, fetch: async () => { fetches++; return new Response(); } };
    const run = (...args: string[]) => runCli(["--compare-routes", a, ...args], opts);
    try {
      await writeFile(a, original);
      await writeFile(b, original.replace("/mcp", "/private-test"));
      expect(await run(a)).toBe(0);
      expect(await run(b)).toBe(1);
      expect(log).toContain("  mcp.url -1 +1");
      expect(await run(b, "--json")).toBe(1);
      expect(JSON.parse(log.at(-1)!)).toMatchObject({ appId: "desk", status: "changed" });
      expect(await run("https://private-test.invalid")).toBe(2);
      expect(await run(b, "--json", "--json")).toBe(2);
      await writeFile(b, new Uint8Array([0xff, 0x7d]));
      expect(await run(b)).toBe(2);
      expect(fetches).toBe(0);
      expect(log.join(" ")).not.toContain("private-test");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
