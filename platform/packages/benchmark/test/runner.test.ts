// Browser checks of the runner and the detectors against the fixture server. Skipped where no browser is installed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DETECT } from "../src/browser/detect.ts";
import { launch, type PW } from "../src/browser/playwright.ts";
import { runCard, VARIANTS } from "../src/browser/runner.ts";
import { JobCard } from "../src/jobs.ts";
import { assess, refusalOutcome } from "../src/benchmark.ts";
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
