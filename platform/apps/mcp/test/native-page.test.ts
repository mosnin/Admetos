import { expect, it } from "vitest";
import type { CatalogApp } from "../src/gateway.js";
import { decodePosition, encodePosition, nativePage, type ListPosition } from "../src/native-page.js";

const staticTools = [{ name: "admetos_search" }];
const choices = ["red", "doc.b", "blue"];
function product(id: string, names: string[]): CatalogApp {
  return {
    id, name: id, mcp: "https://" + id + ".example/mcp", scopes: ["context:read"],
    tools: names.map(name => ({ name, effect: "read" })),
  };
}

it("matches a flattened independent ordering for 3,072 traversals, without skipped, repeated or late positions", () => {
  // Four actual counts 0..3. Vary pages, exact or overstated declarations,
  // and reuse. Include a product with only an unrepresentable name.
  let histories = 0;
  const wide = "x".repeat(64);
  for (let code = 0; code < 256; code++) {
    const actual = ["ant", "bee", "cat", "dog"].map((id, i) => ({
      id, names: choices.slice(0, code >> (2 * i) & 3).concat(wide),
    }));
    const ordered = ["admetos_search", ...actual.flatMap(({ id, names }) =>
      names.filter(n => n !== wide).map(n => n === "doc.b" ? "D_" + id + "_doc_b" : id + "_" + n).sort())];
    for (const max of [2, 3, 4]) for (const reuse of [false, true]) for (const dense of [false, true]) {
      const all = actual.map(a => product(a.id, dense ? [...choices, wide] : a.names));
      const seen: string[] = [];
      let position: ListPosition = {};
      const cursors = new Set<string>();
      const hits = new Set<string>();
      for (;;) {
        const page = nativePage(position, staticTools, max, true, reuse ? a => hits.has(a.id) : undefined);
        const rest = all.filter(app => !position.after || app.id > position.after);
        const apps = rest.slice(0, 3);
        let waves = 0;
        outer: for (let start = 0; start < apps.length;) {
          const width = page.width(apps, start, 2);
          if (width < 1 || width > 2 || width > apps.length - start) throw Error("Invalid batch");
          for (const a of apps.slice(start, start + width)) hits.add(a.id);
          waves++;
          for (let i = start; i < start + width; i++) {
            const app = apps[i]!;
            const row = actual.find(a => a.id === app.id)!.names.map(name => ({ name }));
            if (page.add(app, row, apps[i - 1]?.id ?? position.after, i + 1 < apps.length)) {
              // With exact listings, no byte pressure and no reuse, even
              // the last wave must end at the last contributing product.
              if (!dense && !reuse && i !== start + width - 1) throw Error("Unnecessary product");
              break outer;
            }
          }
          start += width;
        }
        if (waves > Math.ceil(apps.length / 2) + 1 || page.tools.length > max) throw Error("Unsafe page");
        seen.push(...page.tools.map(t => t.name));
        const cursor = page.next(rest.length > apps.length ? apps.at(-1)!.id : undefined);
        if (!cursor) break;
        if (cursors.has(cursor) || cursors.size > ordered.length + all.length) throw Error("No progress");
        cursors.add(cursor);
        position = decodePosition(cursor)!;
      }
      expect(seen).toEqual(ordered);
      histories++;
    }
  }
  expect(histories).toBe(3072);
}, 15_000);

it("uses the correct anchor on either side of a product boundary when bytes fill the page", () => {
  // Unmeasured objects use the conservative 64 KiB admission charge.
  const names = Array.from({ length: 34 }, (_, i) => "read_" + String(i).padStart(2, "0"));
  const first = product("drive", names);
  const second = product("mail", ["send"]);
  const row = names.map(name => ({ name }));
  const at = nativePage({}, staticTools, 100, true);
  expect(at.add(first, row.slice(0, 31), undefined, true)).toBe(false);
  expect(at.add(second, [{ name: "send" }], first.id, false)).toBe(true);
  expect(decodePosition(at.next())).toEqual({ after: "drive" });
  const inside = nativePage({}, staticTools, 100, true);
  expect(inside.add(first, row, undefined, true)).toBe(true);
  expect(inside.tools.at(-1)!.name).toBe("drive_read_30");
  const next = nativePage(decodePosition(inside.next())!, staticTools, 100, true);
  expect(next.add(first, row.filter(t => t.name !== "read_30").reverse(), undefined, true)).toBe(false);
  expect(next.tools.map(t => t.name)).toEqual(["drive_read_31", "drive_read_32", "drive_read_33"]);
  expect(next.next()).toBeUndefined();
});

it("bounds the number of waves for every freshness mask and never treats a hit as permission to publish", () => {
  const apps = Array.from({ length: 12 }, (_, i) => product("app" + i, ["read"]));
  for (let mask = 0; mask < 4096; mask++) {
    const page = nativePage({}, staticTools, 100, true, a => Boolean(mask & (1 << apps.indexOf(a))));
    let waves = 0;
    for (let i = 0; i < apps.length;) {
      const n = page.width(apps, i, 6);
      if (n < 1 || n > 6) throw Error("Could not schedule");
      waves++;
      i += n;
    }
    if (waves > 3 || page.tools.length !== 1) throw Error("Invalid speculative wave");
  }
  expect(decodePosition(encodePosition({ after: "drive" }))).toEqual({ after: "drive" });
});
