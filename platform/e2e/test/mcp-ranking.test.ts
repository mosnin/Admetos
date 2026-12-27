import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { AppManifest, federatedToolName } from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import { searchPage, termBit, words, type Anchor, type IndexedTool } from "../../apps/mcp/src/search.js";
import { expectedScore, referenceFields } from "../../apps/mcp/test/search-reference.js";
import { listingFixtures } from "./mcp-fixtures.js";

const queries = [
  "drive files", "send message", "project owner member", "check wallet balance", "calendar", "draft approval",
  "summarize research sources", "search records", "directory", "attachments", "event", "campaign", "message threads",
  "document title", "recipient", "create a new folder", "org budgets", "settings", "payments", "notification delivery",
  "read the latest evidence", "meet", "help", "what is the invoice status", "collab", "read file id", "email for person",
  "get object", "get thread from discussion", "draft", "reaction", "invoice", "grant", "get", "con", "xI2", "id",
  "in", "task", "name",
];
const long = [
  "share status statistics scope source schedule scheduleId screen size stock search selector summary sample " +
    "score similar simple stream start sort segment store stop submit session slots secret script send scope schema status",
  "plan portfolio priority personal policy people projects practice privacy provider payments progress presales prediction " +
    "purchase pipeline proof profile posting presentation provider profile permissions person party project partner previous presentation",
  "change content creator cost calendar current channel command control campaign charge currency choice conversation contact " +
    "commerce console compare clauses cost constraints cards complete clarifying create configuration commitment connector comment",
];
const misses = Array.from({ length: 16 }, (_, i) =>
  String.fromCharCode(97 + i) + "rising" + (i + 17) + " " + String.fromCharCode(112 - i) + "nearly" + (i * 17));

// This is the fixture union for release verification. A live request can
// only rank the current, authorized subset for that workspace and window.
async function catalog(): Promise<IndexedTool[]> {
  const tools: IndexedTool[] = [];
  for (const [id, [source, listing]] of await listingFixtures()) {
    const app = { id, name: AppManifest.parse(source).name };
    const list = record(listing) ? listing.tools : listing;
    if (!Array.isArray(list)) throw Error("Invalid fixture listing for " + id);
    for (const tool of list) {
      if (!record(tool) || typeof tool.name !== "string") throw Error("Invalid tool for " + id);
      tools.push({ app, name: federatedToolName(id, tool.name), tool: { ...tool, name: tool.name } });
    }
  }
  return tools;
}

it("preserves every score, order and continuation across the actual product fixtures", async () => {
  const entries = await catalog();
  const examples = [...queries, ...long, ...misses];
  const k = 8;
  let pages = 0, returned = 0;
  for (const query of examples) {
    expect(new Set(words(query)).size).toBeLessThanOrEqual(32);
    const reference = entries.map(entry => ({ name: entry.name, score: expectedScore(entry, query) }))
      .filter(hit => hit.score > 0)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "en") || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    let start = 0;
    let after: Anchor | undefined;
    do {
      const page = searchPage(entries, query, k, after);
      const hits = page.hits.map(({ tool, score }) => ({ name: tool.name, score }));
      expect(page.valid).toBe(true);
      expect(page.matches).toBe(reference.length);
      expect(hits).toEqual(reference.slice(start, start + k));
      expect(page.more).toBe(start + k < reference.length);
      pages++;
      returned += hits.length;
      if (!page.more) break;
      after = hits.at(-1);
      start += k;
    } while (start < reference.length);
  }
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_RANKING " + JSON.stringify({
    entries: entries.length, queries: examples.length, scores: examples.length * entries.length, pages, returned,
    fieldChecks: compareChecks(entries, examples),
  }));
}, 30_000);

// Count field-level literal membership probes for one complete window
// per query. No timing, hot-path counters or model of CPU instructions.
// Before this revision the app and argument scans shared the global mask.
function compareChecks(entries: IndexedTool[], examples: string[]) {
  const initial = (word: string) => 1 << (word.charCodeAt(0) & 31);
  const before = [0, 0, 0, 0], current = [0, 0, 0, 0];
  const terms = examples.flatMap(query => [...new Set(words(query))]);
  for (const entry of entries) {
    const { name, description, app, args } = referenceFields(entry);
    const fields = [name, description, app, args];
    const union = [...name, ...description, ...app, ...args];
    for (const [i, field] of fields.entries()) {
      const old = new Set((i < 2 ? [...field] : union).map(initial));
      const bits = new Set([...field].map(termBit));
      const initials = new Set([...field].map(initial));
      for (const term of terms) {
        if (old.has(initial(term))) before[i] = before[i]! + 1;
        if (bits.has(termBit(term)) && initials.has(initial(term))) current[i] = current[i]! + 1;
      }
    }
  }
  return { order: ["name", "text", "app", "arguments"], possible: terms.length * entries.length * 4, before, current };
}

if (process.env.MCP_RANK_BENCH === "1") it("profiles only one scorer per fresh process", async () => {
  const runner = fileURLToPath(new URL("../../apps/mcp/bench/profile.mjs", import.meta.url));
  const input = JSON.stringify({ entries: await catalog(), queries, long, misses });
  const baseline = process.env.MCP_RANK_BASELINE;
  const order = baseline ? [baseline, "", "", baseline, "", baseline, baseline, ""] : ["", "", "", ""];
  let reference: string | undefined;
  for (const [i, file] of order.entries()) {
    // Baseline modules are executable code. This flag is only for a
    // trusted checkout owned by the person running the benchmark.
    const data = JSON.parse(execFileSync(process.execPath,
      ["--expose-gc", runner, ...(file ? [file] : [])],
      { input, encoding: "utf8", timeout: 90_000 }));
    reference ??= data.digest + "/" + data.counter;
    expect(data.digest + "/" + data.counter).toBe(reference);
    const medianNs = Object.fromEntries(Object.entries(data.samples).map(([name, ns]) => {
      const times = (ns as number[]).sort((a, b) => a - b);
      expect(times.length).toBe(name === "cold" ? 42 : 12);
      return [name, (times[times.length / 2 - 1]! + times[times.length / 2]!) / 2];
    }));
    console.log("MCP_RANK_PROFILE " + JSON.stringify({
      node: data.node, run: i + 1, variant: file ? "prior" : "current", digest: data.digest, medianNs,
    }));
  }
}, 750_000);
