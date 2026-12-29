import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mergeMcpLeaders } from "@admetos/contracts";
import { expectedScore, families } from "./search-reference.js";
import { rank, searchPage, summary, words, type IndexedTool } from "../src/search.js";

const t = (app: string, name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): IndexedTool => ({
  name: `${app}_${name}`,
  app: { id: app, name: app[0]!.toUpperCase() + app.slice(1) },
  tool: { name, description, inputSchema: { type: "object", properties, required } },
});

const TOOLS = [
  t("operate", "create_task", "Create a task in a list", { title: {}, listId: {} }, ["title"]),
  t("operate", "list_tasks", "List tasks in a list"),
  t("podium", "post_message", "Post a message to a channel", { channel: {}, body: {} }, ["channel", "body"]),
  t("scalar", "find_contact", "Find a contact by name or email", { email: {} }),
  t("scalar", "create_deal", "Create a deal for a company"),
  t("stored", "searchMemories", "Semantic search over stored memories"),
];
const top = (q: string) => rank(TOOLS, q).map((r) => r.tool.name);

describe("tool search", () => {
  it("shows connection-required inputs without mutating the product schema or a shared search entry", () => {
    const original = t("reports", "publish", "Publish a report", { id: {}, count: {}, recipientDomain: {}, note: {} }, ["id"]);
    const limited: IndexedTool = { ...original, restrictedInputs: [
      { argument: "count", type: "count" }, { argument: "recipientDomain", type: "domain" },
    ] };
    expect(summary(limited).arguments).toEqual(["id", "count", "recipientDomain", "note?"]);
    expect(summary(original).arguments).toEqual(["id", "count?", "recipientDomain?", "note?"]);
    expect(limited.tool.inputSchema).toMatchObject({ required: ["id"] });
  });

  it("splits names, drops filler and stems", () => {
    expect(words("searchMemories for the tasks")).toEqual(["search", "memory", "task"]);
  });

  it("puts the tool that does the thing first", () => {
    expect(top("create a task")[0]).toBe("operate_create_task");
    expect(top("send a message to the team")[0]).toBe("podium_post_message");
    expect(top("look up a person by email")[0]).toBe("scalar_find_contact");
    expect(top("search memories")[0]).toBe("stored_searchMemories");
    expect(top("scalar")).toEqual(["scalar_create_deal", "scalar_find_contact"]);
    expect(top("the a of")).toEqual([]);
    expect(top("zebra")).toEqual([]);
  });

  it("summarizes a tool with its arguments, optional ones marked", () => {
    expect(summary(TOOLS[0]!)).toEqual({ name: "operate_create_task", app: "operate", effect: "destructive", description: "Create a task in a list", arguments: ["title", "listId?"] });
  });
});
describe("bounded search against exhaustive ranking", () => {
  it("retains the same top k under every grouping of three consecutive windows", () => {
    // Oracle uses every hit from each full sort and one stable sort of
    // the concatenation. No heap, truncation or merge on that path.
    const fields = fc.constantFrom("find", "read", "email", "credit", "absent", "people", "list", "meeting");
    const window = fc.array(fc.tuple(fields, fields), { maxLength: 48 });
    fc.assert(fc.property(window, window, window, fc.integer({ min: 1, max: 25 }),
      fc.array(fields, { minLength: 1, maxLength: 4 }), (first, second, third, k, terms) => {
        const query = terms.join(" ");
        const groups = [first, second, third].map((window, g) =>
          window.map(([word, text], i) => t("app" + g, word + "_" + i, text)));
        const exhaustive = groups.flatMap(tools => rank(tools, query)).sort((a, b) => b.score - a.score);
        const [a, b, c] = groups.map(tools => searchPage(tools, query, k));
        const expected = exhaustive.slice(0, k);
        expect(a!.matches + b!.matches + c!.matches).toBe(exhaustive.length);
        expect(mergeMcpLeaders(mergeMcpLeaders(a!.hits, b!.hits, k), c!.hits, k)).toEqual(expected);
        expect(mergeMcpLeaders(a!.hits, mergeMcpLeaders(b!.hits, c!.hits, k), k)).toEqual(expected);
      }), { seed: 20261228, numRuns: 1000 });
  });

  it("every page equals the matching slice, even with ties and many pages", () => {
    const word = fc.constantFrom("Find", "read", "add", "write", "messages", "team", "query", "a", "go", "test", "Alpine");
    fc.assert(fc.property(
      fc.array(fc.tuple(word, word, word), { minLength: 1, maxLength: 120 }),
      fc.array(word, { maxLength: 6 }), fc.integer({ min: 1, max: 25 }),
      (rows, query, k) => {
        const tools = rows.map(([app, name, text], i) => t(app.toLowerCase(), name + "_" + i, text, { [app]: {} }));
        const q = query.join(" ");
        const expected = q ? rank(tools, q) : tools.map((tool) => ({ tool, score: 1 })).sort((a, b) => a.tool.name.localeCompare(b.tool.name, "en"));
        for (let n = 0; n === 0 || n < expected.length; n += k) {
          const anchor = expected[n - 1];
          const actual = searchPage(tools, q, k, anchor && { name: anchor.tool.name, score: anchor.score });
          expect(actual.valid).toBe(true);
          expect(actual.hits).toEqual(expected.slice(n, n + k));
          expect(actual.matches).toBe(expected.length);
          expect(actual.more).toBe(expected.length > n + k);
        }
      },
    ), { seed: 20261226, numRuns: 500 });
  });

  it("drops an invisible cursor and never reuses a previous product title", () => {
    const tool = t("alpha", "list_tasks", "Search");
    const first = searchPage([tool], "alpha", 1).hits[0]!;
    expect(searchPage([], "alpha", 1, { name: first.tool.name, score: first.score }).valid).toBe(false);
    expect(searchPage([{ ...tool, app: { id: "zz", name: "Omega" } }], "alpha", 1).matches).toBe(0);
    expect(searchPage([tool], "alpha", 1).matches).toBe(1);
  });
});
it("retains the original tokenizer's boundaries and stemming for mixed case, punctuation and Unicode", () => {
  // Independent reference boundaries. Stemming is already tested above.
  const alphabet = "readAccess_ÄΩİ12ABC3Xabc-.$@ 😀";
  const random = fc.array(fc.constantFrom(...alphabet), { maxLength: 210 }).map(a => a.join(""));
  fc.assert(fc.property(random, value => {
    const parts = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
    expect(words(value)).toEqual(parts.flatMap(part => words(part)));
  }), { seed: 18, numRuns: 2000 });
});
it("matches the reference for every ASCII boundary sequence through length seven", () => {
  // Representatives of lower, upper, digit and separator. These words
  // contain neither a stop word nor a stemming suffix.
  const alphabet = ["b", "D", "3", "_"];
  let checked = 0;
  function visit(value: string) {
    const expected = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (words(value).join(" ") !== expected.join(" ")) throw Error("Different boundaries for " + value);
    checked++;
    if (value.length < 7) for (const c of alphabet) visit(value + c);
  }
  visit("");
  expect(checked).toBe(21845);
});

it("preserves the original word, prefix and synonym scores including misses, repeats and competing fields", () => {
  const stems = [...new Set(families.flat())];
  for (const left of stems) {
    const entries = stems.flatMap(right => [t("zz", right, ""), t("zz", "tool", right)]);
    const actual = new Map(rank(entries, left).map(row => [row.tool, row.score]));
    for (const tool of entries) {
      const score = expectedScore(tool, left);
      if ((actual.get(tool) ?? 0) !== score) throw Error("Score mismatch for " + left + " and " + tool.name);
    }
  }
  // Different normalized terms can share a bit in the field filter.
  const token = fc.constantFrom(...stems, "1", "9", "readme", "rea", "memories", "meetings", "getUser", "reading", "notifyAll", "te", "item_id", "İ", "the");
  const phrase = fc.array(token, { maxLength: 6 }).map(a => a.join(" "));
  fc.assert(fc.property(token, token, phrase, token, phrase, (app, name, desc, arg, query) => {
    const entry = t(app, name, desc, { [arg]: {} });
    const expected = expectedScore(entry, query);
    for (let i = 0; i < 3; i++) {
      expect(rank([entry], query)[0]?.score ?? 0).toBe(expected);
    }
  }), { seed: 81224, numRuns: 1500 });
}, 30_000);

it("keeps every one-, two- and three-character token class across all four fields", () => {
  // Every longer literal or permitted prefix shares its first three
  // normalized code units. A shorter prefix alone must never match.
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const check = (query: string) => {
    if (!words(query).length) return;
    const suffix = query + "tail";
    const entry = t(query, suffix, suffix, { [query]: {} });
    const actual = rank([entry], query)[0]?.score;
    // App and argument name are equal. The other two fields can add
    // two points and half a point respectively for an eligible prefix.
    const expected = query.length < 3 ? 4 : 6.5;
    if (actual !== expected) throw Error("Lost a field for " + query);
  };
  for (const a of alphabet) {
    check(a);
    for (const b of alphabet) {
      check(a + b);
      for (const c of alphabet) check(a + b + c);
    }
  }
}, 15_000);
