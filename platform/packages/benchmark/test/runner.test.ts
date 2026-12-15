// Browser checks of the runner and the detectors against the fixture server. Skipped where no browser is installed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DETECT } from "../src/browser/detect.ts";
import { launch, type PW } from "../src/browser/playwright.ts";
import { runAct, runCard, VARIANTS } from "../src/browser/runner.ts";
import { ProductConfig } from "../src/product.ts";
import { JobCard } from "../src/jobs.ts";
import { assess, refusalOutcome, warmUp } from "../src/benchmark.ts";
import { startFixture, type Fixture } from "./fixture/app.ts";
import { baseCard, config } from "./fixture/notes.ts";

const browser: PW | null = await launch();

describe.skipIf(!browser)("the runner and the detectors in a browser", () => {
  let fx: Fixture;
  beforeAll(async () => {
    fx = await startFixture();
  });
  afterAll(async () => {
    await fx?.close();
    await browser?.close();
  });

  it("counts a slow response in the time to the next needed control", async () => {
    const card = JobCard.parse({
      id: "reveal",
      version: 1,
      product: "fixture",
      sentence: "Load, then go on",
      kind: "core",
      start: "/reveal",
      personas: [{ id: "a" }, { id: "b" }, { id: "c" }],
      fields: {},
      assert: [{ absent: { role: "button", name: "Nothing" } }],
      script: [{ click: { role: "button", name: "Load" } }, { click: { role: "button", name: "Next" } }],
      agent: [],
      writes: [],
    });
    const r = await runCard(browser, card, card.personas[0]!, { url: fx.url, profile: VARIANTS[0]! });
    expect(r.error).toBeNull();
    expect(r.ttnc[1]).toBeGreaterThanOrEqual(1_500);
  }, 60_000);

  it("arms failures after the first screen: an honest screen passes, an optimistic one trips the gate", async () => {
    const probe = () => runCard(browser, baseCard, baseCard.personas[0]!, { url: fx.url, profile: VARIANTS[0]!, arm: "__fixtureFail", timeoutMs: 4_000 });
    const gates = (r: Awaited<ReturnType<typeof probe>>) =>
      assess({ collected: { product: "notes", url: fx.url, passes: [], captures: [], refused: [r], acts: [], crawl: [], security: null, hosts: [] }, cards: [baseCard], registry: [baseCard], config: { ...config, failArm: "__fixtureFail" }, manifests: [] }).gates.map((g) => g.gate);
    fx.optimistic = false;
    const honest = await probe();
    expect(refusalOutcome(honest, baseCard)).toBe("honest");
    expect(gates(honest)).toEqual([]);
    fx.optimistic = true;
    const optimistic = await probe();
    fx.optimistic = false;
    expect(refusalOutcome(optimistic, baseCard)).toBe("shows success");
    expect(gates(optimistic)).toEqual(["uncorrected_false_success"]);
  }, 60_000);

  it("does not count a share that failed as finished, though an earlier share is still on screen", async () => {
    const card = JobCard.parse({
      id: "share",
      version: 1,
      product: "fixture",
      sentence: "Let {person} view the update",
      kind: "core",
      start: "/share",
      personas: [{ id: "a", wants: { person: "Cleo Park", role: "Can view" } }, { id: "b", wants: { person: "Ben Ito", role: "Can edit" } }, { id: "c", wants: { person: "Nia Brooks", role: "Can view" } }],
      fields: {},
      assert: [{ row: { role: "listitem", has: ["{person}", "{wants.role}"] } }],
      script: [{ fill: { role: "textbox", name: "Person" }, value: "{person}" }, { click: { role: "button", name: "{wants.role}" } }, { click: { role: "button", name: "Share" } }],
      agent: [],
      writes: [],
    });
    const persona = card.personas[0]!;
    const ok = await runCard(browser, card, persona, { url: fx.url, profile: VARIANTS[0]! });
    expect(ok.error).toBeNull();
    expect(ok.finished).toBe(true);
    const failed = await runCard(browser, card, persona, { url: fx.url, profile: VARIANTS[0]!, arm: "__fixtureFail" });
    expect(failed.steps).toBe(card.script.length);
    expect(failed.finished).toBe(false);
    // The assertion the row check replaced holds on the failed run: the seeded row already says "Can view".
    const weak = JobCard.parse({ ...card, assert: [{ visible: { role: "heading", name: "Shared with" } }, { text: "{wants.role}" }] });
    expect((await runCard(browser, weak, persona, { url: fx.url, profile: VARIANTS[0]!, arm: "__fixtureFail" })).finished).toBe(true);
  }, 60_000);

  it("keeps the interactions and timings of a document the job navigated away from", async () => {
    const card = JobCard.parse({
      id: "nav",
      version: 1,
      product: "fixture",
      sentence: "Work, then go on",
      kind: "core",
      start: "/nav",
      personas: [{ id: "a" }, { id: "b" }, { id: "c" }],
      fields: {},
      assert: [{ visible: { role: "heading", name: "Done" } }],
      script: [{ click: { role: "button", name: "Work" } }, { click: { role: "link", name: "Go on" } }],
      agent: [],
      writes: [],
    });
    const r = await runCard(browser, card, card.personas[0]!, { url: fx.url, profile: VARIANTS[0]! });
    expect(r.error).toBeNull();
    expect(r.finished).toBe(true);
    expect(r.interactions).toBe(2);
    expect(r.log).toEqual(["pointer", "pointer"]);
    // The 300 ms handler ran on the first document; its interaction still sets INP.
    expect(r.inp).toBeGreaterThanOrEqual(250);
  }, 60_000);

  const renameCard = (first: object) =>
    JobCard.parse({
      id: "rename",
      version: 1,
      product: "fixture",
      sentence: "Rename the report",
      kind: "core",
      start: "/rename",
      personas: [{ id: "a" }, { id: "b" }, { id: "c" }],
      fields: {},
      assert: [{ visible: { role: "heading", name: "Renamed Plan.md" } }],
      script: [first, { fill: { role: "textbox", name: "Name" }, value: "Plan.md" }, { press: "Enter" }],
      agent: [],
      writes: [],
    });

  it("types over a selection the page made, and does not count the focus the page moved in answer to a press", async () => {
    const card = renameCard({ click: { role: "button", name: "Edit" } });
    const r = await runCard(browser, card, card.personas[0]!, { url: fx.url, profile: VARIANTS[0]! });
    expect(r.error).toBeNull();
    expect(r.finished).toBe(true);
    // No select-all (the stem was already selected) and no "focus" (the page focused the field 200 ms after Edit).
    expect(r.log).toEqual(["pointer", "key:Enter"]);
    expect(r.interactions).toBe(2);
  }, 60_000);

  it("counts a double-click as one interaction", async () => {
    const card = renameCard({ dblclick: { role: "button", name: "Report.md" } });
    const r = await runCard(browser, card, card.personas[0]!, { url: fx.url, profile: VARIANTS[0]! });
    expect(r.error).toBeNull();
    expect(r.finished).toBe(true);
    expect(r.log).toEqual(["pointer", "key:Enter"]);
  }, 60_000);

  it("does not click a tab that is already the chosen one, and still clicks one that is not", async () => {
    const card = (tab: string) =>
      JobCard.parse({
        id: "tabs",
        version: 1,
        product: "fixture",
        sentence: "Share with access",
        kind: "core",
        start: "/tabs",
        personas: [{ id: "a" }, { id: "b" }, { id: "c" }],
        fields: {},
        assert: [{ visible: { role: "heading", name: `Shared as ${tab}` } }],
        script: [{ click: { role: "tab", name: tab } }, { click: { role: "button", name: "Share" } }],
        agent: [],
        writes: [],
      });
    const kept = await runCard(browser, card("Can edit"), card("Can edit").personas[0]!, { url: fx.url, profile: VARIANTS[0]! });
    expect(kept.finished).toBe(true);
    expect(kept.log).toEqual(["pointer"]);
    const changed = await runCard(browser, card("Can view"), card("Can view").personas[0]!, { url: fx.url, profile: VARIANTS[0]! });
    expect(changed.finished).toBe(true);
    expect(changed.log).toEqual(["pointer", "pointer"]);
  }, 60_000);

  it("visits each start page once before anything is measured", async () => {
    const before = fx.hits["/rename"] ?? 0;
    const card = renameCard({ click: { role: "button", name: "Edit" } });
    const urls = await warmUp(browser, fx.url, [card, { ...card, id: "rename-2" }]);
    expect(urls).toEqual([`${fx.url}/rename`]);
    expect((fx.hits["/rename"] ?? 0) - before).toBe(1);
  }, 60_000);

  it("probes delete forever: forgiving only when cancelling its confirmation keeps the file", async () => {
    const purge = (ask: string) =>
      ProductConfig.parse({
        id: "notes",
        name: "Notes",
        acts: [
          {
            id: "delete-forever",
            label: "Delete forever",
            query: { ask },
            start: "/purge",
            steps: [{ click: { role: "button", name: "Delete Old.md forever" } }, { click: { role: "button", name: "Delete forever" } }],
            gone: [{ absent: { role: "button", name: "Delete Old.md forever" } }],
            worldIrreversible: true,
            confirm: { at: 1, cancel: [{ click: { role: "button", name: "Cancel" } }], kept: [{ visible: { role: "button", name: "Delete Old.md forever" } }] },
          },
        ],
      });
    const score = async (ask: string) => {
      const cfg = purge(ask);
      const r = await runAct(browser, fx.url, cfg.acts[0]!);
      const a = assess({ collected: { product: "notes", url: fx.url, passes: [], captures: [], refused: [], acts: [r], crawl: [], security: null, hosts: [] }, cards: [baseCard], registry: [baseCard], config: cfg, manifests: [] });
      return { r, raw: a.measures.find((m) => m.id === "forgiveness.acts")!.raw, what: a.findings.filter((f) => f.dimension === "forgiveness").map((f) => f.what) };
    };
    const asks = await score("1");
    expect(asks.r).toMatchObject({ ran: true, gone: true, asked: true, error: null });
    expect(asks.raw).toEqual({ kind: "defect", clean: 1, units: 1 });
    // A confirmation that only appears after the file is gone: cancelling it keeps nothing, so it is a defect.
    const blunt = await score("0");
    expect(blunt.r).toMatchObject({ gone: true, asked: false });
    expect(blunt.raw).toEqual({ kind: "defect", clean: 0, units: 1 });
    expect(blunt.what).toEqual(['"Delete forever" cannot be undone and cancelling its confirmation did not keep the state']);
  }, 60_000);

  it("reads corner radii and flags a rounded rectangle that is not a squircle", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${fx.url}/corners`);
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("card")!).getPropertyValue("border-top-left-radius"))).toBe("12px");
    const supported: boolean = await page.evaluate(() => CSS.supports("corner-shape", "squircle"));
    const findings = (await page.evaluate(DETECT, { typeScale: [] })) as { check: string; msg: string }[];
    const corners = findings.filter((f) => f.check === "corner");
    if (supported) {
      expect(corners).toHaveLength(1);
      expect(corners[0]!.msg).toMatch(/radius 12px/);
    } else expect(corners).toHaveLength(0);
    await context.close();
  }, 60_000);

  it("ignores corners too small to see and still flags a real one", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.setContent(`<main><p>Saved <i id="icon" style="display:inline-block;width:16px;height:16px;border-radius:1px;background:#888"></i></p>
<p>Tick <i id="tiny" style="display:inline-block;width:6px;height:16px;border-radius:2px;background:#888"></i></p>
<textarea id="note" style="width:240px;height:80px;border-radius:14px;border:1px solid #888">Note</textarea></main>`);
    const supported: boolean = await page.evaluate(() => CSS.supports("corner-shape", "squircle"));
    const findings = (await page.evaluate(DETECT, { typeScale: [] })) as { check: string; msg: string }[];
    const corners = findings.filter((f) => f.check === "corner").map((f) => f.msg);
    if (supported) {
      expect(corners).toHaveLength(1);
      expect(corners[0]).toMatch(/radius 14px.*<textarea>/);
    } else expect(corners).toHaveLength(0);
    await context.close();
  }, 60_000);

  it("detects placeholder icons from the page: the generator's mark or its exact square, not a real icon", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const sq = (mark: string) => `<svg width="24" height="24" viewBox="0 0 24 24"><rect ${mark} x="4.75" y="4.75" width="14.5" height="14.5" rx="3.25" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.35"/></svg>`;
    await page.setContent(`<main><p>Real <svg width="24" height="24" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2" fill="none" stroke="currentColor"/></svg></p></main>`);
    const none = (await page.evaluate(DETECT, { typeScale: [] })) as { check: string; msg: string }[];
    expect(none.filter((f) => f.check === "placeholder-icon")).toEqual([]);
    await page.setContent(`<main><p>Marked ${sq('data-icon-placeholder=""')}</p><p>Older build ${sq("")}</p></main>`);
    const found = ((await page.evaluate(DETECT, { typeScale: [] })) as { check: string; msg: string }[]).filter((f) => f.check === "placeholder-icon");
    expect(found.map((f) => f.msg)).toEqual(["2 placeholder icons"]);
    await context.close();
  }, 60_000);

  it("flags opaque dots of any colour, and not a dot with no paint", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const dot = (id: string, bg: string) => `<span id="${id}" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${bg}"></span>`;
    await page.setContent(`<main><p>Black ${dot("black", "rgb(0, 0, 0)")}</p><p>Red ${dot("red", "rgb(255, 0, 0)")}</p><p>Blue ${dot("blue", "rgb(0, 0, 255)")}</p><p>Clear ${dot("clear", "rgba(255, 0, 0, 0)")}</p></main>`);
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("black")!).backgroundColor)).toBe("rgb(0, 0, 0)");
    const findings = (await page.evaluate(DETECT, { typeScale: [] })) as { check: string; msg: string }[];
    const dots = findings.filter((f) => f.check === "dot").map((f) => f.msg);
    expect(dots).toHaveLength(3);
    for (const c of ["Black", "Red", "Blue"]) expect(dots.some((m) => m.includes(c))).toBe(true);
    expect(dots.some((m) => m.includes("Clear"))).toBe(false);
    await context.close();
  }, 60_000);
});
