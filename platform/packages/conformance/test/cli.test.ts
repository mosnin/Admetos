import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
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
