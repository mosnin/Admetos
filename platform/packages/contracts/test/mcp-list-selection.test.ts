import { expect, it } from "vitest";
import { mcpListCatalog, mcpListSelectionSize } from "../src/index.js";

const names = Array.from({ length: 500 }, (_, i) => "read." + String(i).padStart(3, "0"));

it("round trips every nonempty subset up to twelve same-scope tools independently of declaration order", async () => {
  const series: string[][] = [];
  for (let n = 1; n <= 12; n++) {
    const basis = names.slice(0, n);
    const writer = mcpListCatalog("notes", [...basis].reverse());
    const reader = mcpListCatalog("notes", basis);
    const codes: string[] = [];
    for (let mask = 1; mask < (1 << n); mask++) {
      const selected = basis.filter((_, i) => mask & (1 << i));
      const view = await writer.issue([...selected].reverse());
      const decoded = [...await reader.open(view)];
      if (mcpListSelectionSize(view) !== selected.length) throw Error("Wrong selection size");
      if (JSON.stringify(decoded) !== JSON.stringify(selected)) throw Error("Name mismatch at " + n + "/" + mask);
      codes.push(view.bits);
    }
    expect(new Set(codes).size).toBe((1 << n) - 1);
    series.push(codes);
  }
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_SELECTION_GRID " + JSON.stringify(series));
}, 15_000);

it("uses a bounded canonical form at every permissible catalog size", async () => {
  for (let n = 1; n <= 500; n++) {
    const basis = names.slice(0, n);
    const writer = mcpListCatalog("notes", basis);
    const selected = basis.filter((_, i) => i % 3 === 0 || i === n - 1);
    const view = await writer.issue(selected);
    expect(view.count).toBe(n);
    expect(mcpListSelectionSize(view)).toBe(selected.length);
    expect(view.bits.length).toBe(Math.ceil(Math.ceil(n / 8) * 8 / 6));
    expect(view.bits.length).toBeLessThanOrEqual(84);
    expect([...await writer.open(view)]).toEqual(selected);
  }
  const largest = mcpListCatalog("notes", names);
  const view = await largest.issue(names);
  expect([...await largest.open(view)]).toEqual(names);
  expect(JSON.stringify(view).length).toBeLessThan(205);
  expect(JSON.stringify(view)).not.toContain("read.");
}, 15_000);

it("binds exact case-sensitive names and rejects empty, stale or ambiguous catalogs and encodings", async () => {
  const basis = ["get", "GET", "get.v1", "get-v1"];
  const issuer = mcpListCatalog("notes", basis);
  const grant = await issuer.issue(["GET", "get.v1"]);
  expect(grant.bits).toBe("CQ");
  expect([...await issuer.open(grant)]).toEqual(["GET", "get.v1"]);
  for (const product of [
    mcpListCatalog("wiki", basis), mcpListCatalog("notes", basis.slice(0, 3)),
    mcpListCatalog("notes", [...basis.slice(0, 3), "get_v1"]),
  ]) await expect(product.open(grant)).rejects.toThrow();
  for (const patch of [
    { v: 2 }, { extra: 0 }, { count: "4" }, { count: 5 }, { bits: "" },
    { bits: "AA" }, { bits: "CQA" }, { bits: "CQ==" }, { bits: "CR" }, { bits: "gA" },
    { bits: "__" }, { bits: "//" }, { bits: null }, { catalog: "sha256:" + "0".repeat(64) },
  ]) await expect(issuer.open({ ...grant, ...patch })).rejects.toThrow();
  for (const chosen of [[], ["other"], ["GET", "GET"]]) await expect(issuer.issue(chosen)).rejects.toThrow();
  for (const declared of [[], ["GET", "GET"], ["non ascii"], [...names, "one_more"]]) {
    expect(() => mcpListCatalog("notes", declared)).toThrow();
  }
  for (const id of ["admetos", "", "not valid"]) expect(() => mcpListCatalog(id, basis)).toThrow();
});
