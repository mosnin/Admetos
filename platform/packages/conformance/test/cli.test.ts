import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { pinnedLookup } from "../src/node-manifest.js";
import { runCli } from "../src/run.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const valid = JSON.parse(readFileSync(fixture("admetos-app.json"), "utf8"));

function io(fetchImpl?: typeof fetch) {
  const out: string[] = [];
  const err: string[] = [];
  const requested: string[] = [];
  const f = fetchImpl ?? (async (input: RequestInfo | URL) => {
    requested.push(String(input));
    return new Response(JSON.stringify(valid), { headers: { "content-type": "application/json" } });
  });
  return { out, err, requested, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l), fetch: f as typeof fetch } };
}

describe("admetos-conformance CLI", () => {
  it("passes a valid manifest file", async () => {
    const t = io();
    expect(await runCli([fixture("admetos-app.json")], t.io)).toBe(0);
    expect(t.out).toEqual(["ok  demo: manifest valid"]);
  });

  it("fails an invalid manifest file and lists every problem", async () => {
    const t = io();
    expect(await runCli([fixture("invalid-app.json")], t.io)).toBe(1);
    expect(t.err.length).toBeGreaterThan(1);
    expect(t.err.every((l) => l.startsWith("err "))).toBe(true);
  });

  it("exits 2 when the file cannot be read", async () => {
    const t = io();
    expect(await runCli([fixture("missing.json")], t.io)).toBe(2);
  });

  it("fetches the well-known manifest for an origin", async () => {
    const t = io();
    expect(await runCli(["https://demo.example"], t.io)).toBe(0);
    expect(t.requested).toEqual(["https://demo.example/.well-known/admetos-app.json"]);
  });

  it("fetches a manifest URL as given", async () => {
    const t = io();
    expect(await runCli(["https://demo.example/manifests/app.json"], t.io)).toBe(0);
    expect(t.requested).toEqual(["https://demo.example/manifests/app.json"]);
  });

  it("fails when the server does not return the manifest", async () => {
    const t = io(async () => new Response("nope", { status: 404 }));
    expect(await runCli(["https://demo.example"], t.io)).toBe(1);
    expect(t.err[0]).toContain("404");
  });

  it("refuses unknown flags and extra arguments", async () => {
    expect(await runCli(["--strict", "a.json"], io().io)).toBe(2);
    expect(await runCli(["a.json", "b.json"], io().io)).toBe(2);
    const t = io();
    expect(await runCli(["--help"], t.io)).toBe(0);
    expect(t.out[0]).toContain("usage:");
  });
});

describe("manifest import boundaries", () => {
  it("takes only public HTTPS URLs without credentials or query secrets", async () => {
    for (const url of [
      "http://demo.example", "https://localhost", "https://demo.example:444", "https://demo.example/#private",
      "https://private@demo.example/app.json", "https://demo.example/?private", "https://127.0.0.1/app.json",
    ]) {
      const t = io();
      expect(await runCli([url], t.io)).toBe(2);
      expect(t.requested).toEqual([]);
      expect(t.err.join(" ")).not.toContain("private");
    }
  });

  it("keeps explicit paths under the same network and byte limits as discovery", async () => {
    for (const path of ["", "/manifest.json"]) {
      for (const body of [
        '{"id":"a","\\u0069d":"private"}', '{"id":"private"', " ".repeat(65_537),
      ]) {
        let init: RequestInit | undefined;
        const t = io(async (_url, options) => {
          init = options;
          return new Response(body);
        });
        expect(await runCli(["https://demo.example" + path], t.io)).toBe(2);
        expect(init).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store" });
        expect(t.err.join(" ")).not.toContain("private");
      }
    }
  });

  it("uses the checked IP for both Node lookup signatures", () => {
    const lookup = pinnedLookup("93.184.216.34");
    let seen = 0;
    lookup("demo.example", {}, (error, address, family) => {
      expect(error).toBeNull();
      expect([address, family]).toEqual(["93.184.216.34", 4]);
      seen++;
    });
    lookup("demo.example", { all: true }, (error, addresses) => {
      expect(error).toBeNull();
      expect(addresses).toEqual([{ address: "93.184.216.34", family: 4 }]);
      seen++;
    });
    expect(() => pinnedLookup("demo.example")).toThrow();
    expect(seen).toBe(2);
  });
});
