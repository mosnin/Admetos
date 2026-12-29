import { afterEach, describe, it, expect, vi } from "vitest";
import { fileDiagnostic } from "../src/diagnostics.js";
import { withTrace } from "@admetos/sdk/trace";
import { http, world } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

describe("Files request paths", () => {
  it("records a fixed category without binding or parser exception text", () => {
    const issue = new Error("D1_ERROR: visitor private-example");
    issue.name = "privateToken";
    expect(fileDiagnostic(issue)).toEqual({ errorName: "Error", source: "database" });
    expect(fileDiagnostic(new TypeError("R2_GET private-example"))).toEqual({ errorName: "TypeError", source: "storage" });
    expect(fileDiagnostic("private-example")).toEqual({ errorName: "Error" });
  });
  it("keeps link, request, visitor, upload, version and grant values out of diagnostics", async () => {
    const { app } = await http(world());
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    vi.spyOn(console, "error").mockImplementation((line: string) => void lines.push(line));
    const serve = withTrace("drive", (r) => app.fetch(r), { routeOnly: true });
    const paths = [
      ["GET", "/healthz", "/healthz"],
      ["GET", "/l/private-example", "/l/:token"],
      ["GET", "/z/private-example", "/z/:ticket"],
      ["GET", "/visit/private-example/content", "/visit/:id/:part"],
      ["GET", "/c/private-example/private-v", "/c/:file/:version"],
      ["PUT", "/r/private-example/uploads/private-upload/parts/1", "/r/:token/uploads/:id/parts/:n"],
      ["GET", "/v1/files/private-example/content", "/v1/files/:id/content"],
      ["POST", "/v1/selections/private-example/open", "/v1/selections/:grant/open"],
      ["GET", "/v1/uploads/private-example", "/v1/uploads/:id"],
      ["GET", "/private-example/unregistered", "/:unknown"],
    ] as const;
    for (const [method, url, path] of paths) {
      const r = await serve(new Request("https://drive.example" + url + "?querysecret", { method }));
      if (url === "/healthz") expect(r.ok).toBe(true);
      const entry = JSON.parse(lines.at(-1)!);
      expect(entry).toMatchObject({ path, status: r.status, method });
    }
    expect(lines.join("")).not.toMatch(/private-|querysecret/);
  });
});
