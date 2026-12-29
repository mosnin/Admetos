import { expect, it } from "vitest";
import { POLICY_EFFECTS, type PolicyEffect } from "@admetos/contracts";
import { reviewInventory, validateInventoryReview, type GatewayInventoryReviewInput } from "../src/mcp-inventory-review.js";
import type { GatewayInventoryResult, GatewayInventoryTool } from "../src/mcp-inventory.js";

const subject = {
  issuer: "https://accounts.example", url: "https://gateway.example/sales",
  clientId: "registered", organization: "org_local", subject: "usr_local",
};
const profile = "sha256:" + "a".repeat(64);
const input = (): GatewayInventoryReviewInput => ({ profile, signal: AbortSignal.timeout(30_000) });
const view = (tools: readonly GatewayInventoryTool[]): GatewayInventoryResult =>
  ({ complete: true, tools, windows: 1, bytes: 8192 });
async function digest(text: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return "sha256:" + Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}
const one = view([{ app: "aa", name: "aa_list", effect: "read" }]);

it("binds private observations to a reviewed profile, filter and signed-in account before fetching tools", async () => {
  const q = { ...input(), effect: "read" as const };
  const a = await reviewInventory(q, subject, async () => one);
  const b = await reviewInventory(q, subject, async () => one);
  expect(a.differences).toBeUndefined();
  expect(a.snapshot.digest).not.toBe(b.snapshot.digest);
  expect(a.snapshot.digest).toBe(await digest(a.snapshot.text));
  expect(Object.isFrozen(a.snapshot)).toBe(true);
  for (const v of Object.values(subject)) expect(a.snapshot.text).not.toContain(v);
  const baseline = a.snapshot;
  const again = await reviewInventory({ ...q, baseline }, subject, async () => one);
  expect(again.snapshot).toEqual(a.snapshot);
  expect(again.differences).toEqual([]);
  let calls = 0;
  const observe = async () => { calls++; return one; };
  for (const key of Object.keys(subject)) {
    await expect(reviewInventory({ ...q, baseline }, { ...subject, [key]: "another" }, observe)).rejects.toThrow(TypeError);
  }
  for (const extra of [{ effect: undefined }, { effect: "write" as const }, { profile: "sha256:" + "b".repeat(64) },
    { baseline: { ...a.snapshot, digest: b.snapshot.digest } }, { field: "unexpected" }]) {
    await expect(reviewInventory({ ...q, baseline, ...extra }, subject, observe)).rejects.toThrow(TypeError);
  }
  expect(calls).toBe(0);
});

it("checks canonical file spelling and order even for newly pinned input", async () => {
  const a = await reviewInventory(input(), subject, async () => one);
  const obj = JSON.parse(a.snapshot.text);
  const tooMany = Array.from({ length: 501 }, (_, i) => ["zz_" + String(i).padStart(3, "0"), "read"]);
  const invalid = [a.snapshot.text.trim(), a.snapshot.text.replace(/\n/, "\r\n"), "[", "{}", "null",
    a.snapshot.text.replace('{"format":', '{"format":"extra","format":'),
    ...[{ extra: true }, { salt: "fixed" }, { profile: "wrong" }, { format: "v2" }, { account: "user" },
      { effect: "read" }, { tools: tooMany }, { tools: Array(16_385).fill(null) },
      ...[null, [[]], [["zz", "read"]], [["zz_x", null]], [["admetos_search", "read"]], [["aa_a", "bad"]],
        [["zz_.", "external", "more"]], [["aa_z", "read"], ["aa_z", "external"]],
        [["aa-pro_x", "read"], ["aa_a", "read"]], [["ee_x", "read"], ["bb_z", "write"]],
      ].map(tools => ({ tools })),
    ].map(edit => JSON.stringify({ ...obj, ...edit }) + "\n"),
  ];
  for (const text of invalid) {
    await expect(validateInventoryReview({ ...input(), baseline: { text, digest: await digest(text) } })).rejects.toThrow(TypeError);
  }
  await expect(validateInventoryReview({ ...input(), baseline: a.snapshot })).resolves.toBeUndefined();
  const controller = new AbortController();
  await expect(reviewInventory({ ...input(), signal: controller.signal }, subject, async () => {
    controller.abort();
    return one;
  })).rejects.toMatchObject({ name: "AbortError" });
});

declare const process: { env: Record<string, string | undefined> };
const exhaustive = process.env.MCP_INVENTORY_DIFFERENCES === "1";
const names = ["aa_z", "aa-pro_a.b", "zz_last"];
type State = (PolicyEffect | null)[];
const state = (i: number): State => names.map((_, n) => [null, ...POLICY_EFFECTS][Math.floor(i / 5 ** n) % 5]!);
const entries = (row: State) => row.flatMap((effect, i) => {
  const name = names[i]!;
  return effect ? [{ app: name.split("_")[0]!, name, effect }] : [];
});

it("emits complete differences in product order including prefix-related ids and changed effects", async () => {
  const indices = exhaustive ? Array.from({ length: 125 }, (_, i) => i) : [0, 1, 5, 6, 12, 25, 31, 64, 90, 124];
  const signal = AbortSignal.timeout(120_000);
  const counts = { pairs: 0, identical: 0, added: 0, removed: 0, changed: 0 };
  for (const i of indices) {
    const before = state(i);
    const { snapshot: baseline } = await reviewInventory({ signal, profile }, subject, async () => view(entries(before)));
    for (const j of indices) {
      const after = state(j);
      const out = await reviewInventory({ signal, profile, baseline }, subject, async () => view(entries(after)));
      const wanted = names.flatMap((name, k) => before[k] === after[k] ? [] : [{ name, before: before[k], after: after[k] }]);
      if (JSON.stringify(wanted) !== JSON.stringify(out.differences) ||
          (out.snapshot.digest === baseline.digest) !== (i === j)) throw Error("Difference mismatch " + i + " " + j);
      counts.pairs++;
      if (out.differences!.length === 0) counts.identical++;
      for (const item of out.differences!) {
        if (item.before === null) counts.added++;
        else if (item.after === null) counts.removed++;
        else counts.changed++;
      }
    }
  }
  expect(counts.pairs).toBe(indices.length ** 2);
  expect(counts.identical).toBe(indices.length);
  if (exhaustive) console.log("MCP_INVENTORY_DIFFERENCES " + JSON.stringify(counts));
}, 150_000);
