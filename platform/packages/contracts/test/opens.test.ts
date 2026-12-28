import { describe, expect, it } from "vitest";
import { AppManifest, mayReceiveEvent, openerUrl, opensMediaType } from "../src/index.js";

const base = {
  manifestVersion: 1,
  id: "operate",
  name: "Operate",
  description: "Work management for people and agents.",
  homepage: "https://operate.to",
  publisher: { name: "Admetos", url: "https://admetos.org", firstParty: true },
  auth: { redirectUris: ["https://operate.to/api/auth/callback/admetos"], scopes: ["openid"] },
};

describe("opens (ADR 0053 decision 25)", () => {
  it("defaults to none and parses an entry with {urn} once", () => {
    expect(AppManifest.parse(base).opens).toEqual([]);
    const m = AppManifest.parse({ ...base, opens: [{ label: "Page", types: ["text/*", "application/json"], url: "https://operate.to/dashboard/open?file={urn}" }] });
    expect(m.opens[0]!.label).toBe("Page");
  });

  it("refuses a url without {urn}, with it twice, on http, or a bad media type", () => {
    for (const url of ["https://operate.to/open", "https://operate.to/{urn}/{urn}", "http://operate.to/{urn}"]) {
      expect(AppManifest.safeParse({ ...base, opens: [{ label: "Page", types: ["text/*"], url }] }).success).toBe(false);
    }
    expect(AppManifest.safeParse({ ...base, opens: [{ label: "Page", types: ["*/*"], url: "https://operate.to/{urn}" }] }).success).toBe(false);
  });

  it("validates the file template again at expansion", () => {
    const file = "urn:admetos:drive:file:fil_x";
    for (const url of ["https://operate.to/{urn}/../other", "https://{urn}.example", "https://operate.to/open"]) {
      expect(AppManifest.safeParse({ ...base, opens: [{ label: "Page", types: ["text/*"], url }] }).success).toBe(false);
      expect(() => openerUrl(url, file)).toThrow(TypeError);
    }
    expect(() => openerUrl("https://operate.to/open?file={urn}", "invalid")).toThrow(TypeError);
  });

  it("matches a family or an exact type, ignoring parameters", () => {
    expect(opensMediaType(["text/*"], "text/markdown; charset=utf-8")).toBe(true);
    expect(opensMediaType(["text/*"], "application/pdf")).toBe(false);
    expect(opensMediaType(["application/json"], "Application/JSON")).toBe(true);
    expect(openerUrl("https://operate.to/open?file={urn}", "urn:admetos:drive:file:fil_x")).toBe("https://operate.to/open?file=urn%3Aadmetos%3Adrive%3Afile%3Afil_x");
  });
});

describe("events only some apps receive (decision 26)", () => {
  it("gives a remembered folder's events to Stored alone", () => {
    expect(mayReceiveEvent("stored", "com.admetos.drive.memory.file_added")).toBe(true);
    expect(mayReceiveEvent("operate", "com.admetos.drive.memory.folder_remembered")).toBe(false);
    expect(mayReceiveEvent("operate", "com.admetos.drive.file.created")).toBe(true);
  });
});
