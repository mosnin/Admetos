import { describe, expect, it } from "vitest";
import {
  CatalogEntry,
  CatalogToolId,
  RESEARCH_PRICES,
  SCOPES,
  SearchRequest,
  TaskRequest,
  catalogRefusal,
  isPlatformMeter,
  isPlatformPublisher,
  needsResearchAudience,
  parseScopes,
  researchMeter,
  researchPrices,
} from "../src/index.js";

const entry = (over: Partial<CatalogEntry> = {}): CatalogEntry =>
  CatalogEntry.parse({ id: "serp.google-search", title: "Google search", kind: "routed", ownAccount: false, method: "GET", costMicros: 2000, async: false, ...over });

describe("research contract (ADR 0033)", () => {
  it("enumerates the three scopes and links the audience only for them", () => {
    for (const s of ["research:read", "research:run", "catalog:call"]) expect(s in SCOPES).toBe(true);
    expect(parseScopes("research:read catalog:call nonsense")).toEqual(["research:read", "catalog:call"]);
    expect(needsResearchAudience(["openid", "catalog:call"])).toBe(true);
    expect(needsResearchAudience(["openid", "wallet:charge"])).toBe(false);
  });

  it("makes research a platform meter and publisher, and nothing else a meter", () => {
    expect(isPlatformMeter("research")).toBe(true);
    expect(isPlatformMeter("billing")).toBe(false);
    expect(isPlatformPublisher("research")).toBe(true);
  });

  it("calls only catalog tools that read", () => {
    expect(catalogRefusal(entry())).toBeNull();
    expect(catalogRefusal(entry({ kind: "data", method: "POST" }))).toBeNull();
    expect(catalogRefusal(entry({ kind: "action" }))).toMatch(/act on an account/);
    expect(catalogRefusal(entry({ kind: "account" }))).toMatch(/act on an account/);
    expect(catalogRefusal(entry({ ownAccount: true }))).toMatch(/connected account/);
    expect(catalogRefusal(entry({ method: "DELETE" }))).toMatch(/not a read/);
  });

  it("refuses a tool id that is a path or a URL", () => {
    for (const ok of ["serp.google-search", "apollo.people_match", "a"]) expect(CatalogToolId.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["../orgs", "a/b", "https://evil.example", "a?x=1", "a#b", "", "A.B", "a..b"]) expect(CatalogToolId.safeParse(bad).success, bad).toBe(false);
  });

  it("prices in integer micro-dollars and ignores bad overrides", () => {
    for (const v of Object.values(RESEARCH_PRICES)) expect(Number.isSafeInteger(v)).toBe(true);
    const p = researchPrices(JSON.stringify({ "search.fast": 2000, "task.pro": 1.5, nope: 3, entities: -1 }));
    expect(p["search.fast"]).toBe(2000);
    expect(p["task.pro"]).toBe(RESEARCH_PRICES["task.pro"]);
    expect(p.entities).toBe(RESEARCH_PRICES.entities);
    expect(researchPrices("not json")).toEqual({ ...RESEARCH_PRICES });
    expect(researchMeter("task", "pro")).toBe("research.task.pro");
  });

  it("bounds requests", () => {
    expect(SearchRequest.safeParse({ objective: "x", queries: [] }).success).toBe(false);
    expect(SearchRequest.parse({ objective: "x", queries: ["y"] })).toMatchObject({ mode: "advanced", maxResults: 10 });
    expect(TaskRequest.parse({ input: "q" }).processor).toBe("base");
    expect(TaskRequest.safeParse({ input: "q", processor: "turbo" }).success).toBe(false);
    expect(TaskRequest.safeParse({ input: "q", agentId: "usr_1" }).success).toBe(false);
  });
});
