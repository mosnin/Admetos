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
});
