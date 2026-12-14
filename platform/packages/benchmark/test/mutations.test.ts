// The mutation suite (docs/benchmark.md, "How we know the benchmark measures what it claims"): each deliberate
// regression must lower exactly its own dimension outside the noise band of five baseline runs, confirmed by a
// re-run, and leave every other dimension where it was. Needs a browser; skipped where none is installed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assess, collect } from "../src/benchmark.ts";
import { ecosystemDimension } from "../src/score.ts";
import { ecosystemMeasures, type ProductMap } from "../src/ecosystem.ts";
import { JobCard } from "../src/jobs.ts";
import { bootstrapBand, verdict, type Band, type Verdict } from "../src/noise.ts";
import { ProductConfig, type Manifest } from "../src/product.ts";
import { DIMENSIONS, scoreProduct, type Dimension, type GateFailure } from "../src/score.ts";
import { launch, type PW } from "../src/browser/playwright.ts";
import { startFixture, type Fixture, type Mutation } from "./fixture/app.ts";

const browser: PW | null = await launch();

const baseCard = JobCard.parse({
  id: "notes-add",
  version: 1,
  product: "notes",
  sentence: "Add a note saying {text}, tagged {tag}",
  kind: "core",
  start: "/notes",
  personas: [
    { id: "ada", brings: { text: "Call the bank" }, wants: { tag: "home" } },
    { id: "ben", brings: { text: "Book the venue" }, wants: { tag: "work" } },
    { id: "cy", brings: { text: "Buy lemons" }, wants: { tag: "shop" } },
  ],
  fields: { "note.text": "{brings.text}", "note.tag": "{wants.tag}" },
  assert: [{ visible: { role: "button", name: "Delete {text}" } }],
  script: [
    { click: { role: "button", name: "New note" } },
    { fill: { role: "textbox", name: "Note" }, value: "{text}" },
    { fill: { role: "textbox", name: "Tag" }, value: "{wants.tag}" },
    { click: { role: "button", name: "Add" } },
  ],
  agent: [{ tool: "create_note", args: { text: "{text}", tag: "{wants.tag}" } }],
  writes: [{ kind: "note", effect: "create" }],
});

const config = ProductConfig.parse({
  id: "notes",
  name: "Notes",
  acts: [
    {
      id: "delete-note",
      label: "Delete",
      query: { seed: "Groceries" },
      start: "/notes",
      steps: [{ click: { role: "button", name: "Delete Groceries" } }],
      gone: [{ absent: { role: "button", name: "Delete Groceries" } }],
      undo: [{ click: { role: "button", name: "Undo" } }],
      restored: [{ visible: { role: "button", name: "Delete Groceries" } }],
    },
  ],
});

const manifest = (m: Mutation | null, port: number): Manifest[] => [
  {
    id: "notes",
    mcp: { url: `http://127.0.0.1:${port}/mcp`, tools: [{ name: m === "tool" ? "create_tagged_note" : "create_note", effect: "write" }, { name: "delete_note", effect: "destructive" }] },
    objects: [{ kind: "note", is: "document", url: `http://127.0.0.1:${port}/notes?id={id}` }],
  },
  { id: "calendar", objects: [{ kind: "event_slot", is: "work", url: `http://127.0.0.1:${port}/other?id={id}` }] },
];

/** The card as each mutant's maintainer would keep the regression path: only the two path mutations change it. */
function cardFor(m: Mutation | null): JobCard {
  if (m === "deep") return { ...baseCard, script: [{ click: { role: "button", name: "More" } }, { click: { role: "button", name: "Create" } }, ...baseCard.script] };
  if (m === "tool") return { ...baseCard, agent: [{ tool: "create_tagged_note", args: { text: "{text}" } }] };
  return baseCard;
}

const MAP: ProductMap = { owners: { document: ["drive"] }, keystones: {} };

interface Reading {
  dims: Record<Dimension, number | null>;
  passes: Record<Dimension, (number | null)[]>;
  eco: number;
  gates: GateFailure[];
  status: string;
}

let fx: Fixture;

async function read(m: Mutation | null, passes: number): Promise<Reading> {
  fx.mutation = m;
  const card = cardFor(m);
  const manifests = manifest(m, fx.port);
  const collected = await collect(browser, { url: fx.url, config, cards: [card], passes });
  const a = assess({ collected, cards: [card], registry: [card], config, manifests });
  const s = scoreProduct(a.measures, a.gates);
  // The neighbour's screen, for niche separation: the same job offered twice is a defect of the ecosystem.
  const { context, page } = await (async () => {
    const context = await browser.newContext();
    return { context, page: await context.newPage() };
  })();
  await page.goto(`${fx.url}/other`);
  const aria = await page.locator("body").ariaSnapshot();
  await context.close();
  const eco = ecosystemMeasures({ cards: [card], manifests, map: MAP, products: ["notes"], states: [{ product: "calendar", id: "calendar--0", aria }] });
  return {
    dims: Object.fromEntries(s.dimensions.map((d) => [d.dimension, d.score])) as Record<Dimension, number | null>,
    passes: a.passScores,
    eco: ecosystemDimension(eco.measures)!,
    gates: a.gates,
    status: s.status,
  };
}

const OWN: Record<Mutation, Dimension | "ecosystem" | "gate"> = {
  nav: "calm",
  deep: "effort",
  slow: "speed",
  dup: "ecosystem",
  dot: "craft",
  term: "truth",
  noundo: "forgiveness",
  tool: "agent_reach",
  host: "gate",
};

describe.skipIf(!browser)("the mutation suite", () => {
  let base: Reading;
  const bands = {} as Record<Dimension | "ecosystem", Band | null>;

  beforeAll(async () => {
    fx = await startFixture();
    base = await read(null, 5);
    for (const d of DIMENSIONS) {
      const xs = base.passes[d].filter((x): x is number => x !== null);
      bands[d] = xs.length ? bootstrapBand(xs) : null;
    }
    bands.ecosystem = bootstrapBand([base.eco]);
  });
  afterAll(async () => {
    await fx?.close();
    await browser?.close();
  });

  it("the baseline finishes its job and passes every gate", () => {
    expect(base.gates).toEqual([]);
    expect(base.status).toBe("SCORED");
  });

  for (const m of Object.keys(OWN) as Mutation[]) {
    it(`${m} lowers ${OWN[m]} and nothing else`, async () => {
      const run = await read(m, 1);
      const verdicts = {} as Record<string, Verdict>;
      const fell = async (key: Dimension | "ecosystem", first: number | null): Promise<Verdict> => {
        const band = bands[key];
        if (!band || first === null) return "holds";
        const v = verdict(band, first);
        if (v !== "unconfirmed") return v;
        const again = await read(m, 1);
        return verdict(band, first, (key === "ecosystem" ? again.eco : again.dims[key]) ?? undefined);
      };
      for (const d of DIMENSIONS) verdicts[d] = await fell(d, run.dims[d]);
      verdicts.ecosystem = await fell("ecosystem", run.eco);
      const fallen = Object.entries(verdicts).filter(([, v]) => v === "fell").map(([d]) => d);
      if (OWN[m] === "gate") {
        expect(run.gates.map((g) => g.gate)).toEqual(["undeclared_host"]);
        expect(run.status).toBe("BLOCKED");
        expect(fallen).toEqual([]);
      } else {
        expect(run.gates).toEqual([]);
        expect(fallen).toEqual([OWN[m]]);
      }
    }, 600_000);
  }
});
