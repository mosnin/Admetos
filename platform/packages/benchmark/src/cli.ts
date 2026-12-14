#!/usr/bin/env node
// `pnpm benchmark --url <preview> --product <id> [--passes 5] [--out <dir>] [--heldout <file>] [--taste <file>]`
// `pnpm benchmark hash`: re-hash the job cards after the platform team changes one.
//
// Starts nothing: point it at a running preview. Exits 0 when nothing blocked and 1 when a gate did; it never says a
// product is good, only where it stands against its limits and what to fix first.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readConfig } from "./agent.ts";
import { assess, collect } from "./benchmark.ts";
import { launch } from "./browser/playwright.ts";
import { ecosystemMeasures, type ProductMap } from "./ecosystem.ts";
import { hashCard, JobCard, readRegistry } from "./jobs.ts";
import { readProduct, type Manifest } from "./product.ts";
import { buildReport, markdown, writeReport } from "./report.ts";
import { scoreTaste } from "./taste.ts";
import { ecosystemDimension } from "./score.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = resolve(HERE, "../data");
const PLATFORM = resolve(HERE, "../../..");

function args(argv: string[]) {
  const out: Record<string, string | true> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) {
      rest.push(a);
      continue;
    }
    const [k, inline] = a.slice(2).split("=", 2) as [string, string | undefined];
    if (inline !== undefined) out[k] = inline;
    else if (argv[i + 1] && !argv[i + 1]!.startsWith("--")) out[k] = argv[++i]!;
    else out[k] = true;
  }
  return { flags: out, rest };
}

/** Every first-party manifest in this repository: the apps' admetos.app.json and the web app's. */
function repoManifests(): Manifest[] {
  const out: Manifest[] = [];
  const apps = join(PLATFORM, "apps");
  for (const d of readdirSync(apps)) for (const f of ["admetos.app.json", "admetos-app.json"]) {
    const p = join(apps, d, f);
    if (existsSync(p)) out.push(JSON.parse(readFileSync(p, "utf8")) as Manifest);
  }
  return out;
}

async function main(): Promise<number> {
  const { flags, rest } = args(process.argv.slice(2));
  const jobsPath = String(flags.jobs ?? join(DATA, "jobs.json"));
  if (rest[0] === "hash") {
    const raw = JSON.parse(readFileSync(jobsPath, "utf8")) as { jobs: Record<string, unknown>[] };
    for (const j of raw.jobs) if (!j.heldOut) j.hash = hashCard(JobCard.parse(Object.fromEntries(Object.entries(j).filter(([k]) => k !== "hash"))));
    writeFileSync(jobsPath, `${JSON.stringify(raw, null, 2)}\n`);
    console.log(`re-hashed ${raw.jobs.length} cards in ${jobsPath}`);
    return 0;
  }
  const productId = flags.product;
  const url = flags.url;
  if (typeof productId !== "string" || typeof url !== "string") {
    console.error("usage: pnpm benchmark --url <preview origin> --product <id> [--passes 5] [--out <dir>] [--heldout <file>] [--taste <file>] [--mcp <preview MCP endpoint>]");
    return 2;
  }
  const registry = readRegistry(jobsPath, typeof flags.heldout === "string" ? flags.heldout : undefined);
  const all = [...registry.cards, ...registry.heldOutCards];
  const cards = all.filter((c) => c.product === productId);
  if (!cards.length) {
    console.error(`no job cards for ${productId} in ${jobsPath}`);
    return 2;
  }
  const { config, manifests } = readProduct(join(DATA, "products", `${productId}.json`));
  const settings = readConfig(join(DATA, "benchmark.config.json"));
  const out = resolve(String(flags.out ?? `benchmark-report/${productId}`));
  const browser = await launch();
  if (!browser) {
    console.error("no browser: install Playwright and Chromium, or set CHROMIUM_PATH");
    return 2;
  }
  try {
    const passes = Number(flags.passes ?? 5);
    console.log(`benchmark ${productId} against ${url}: ${cards.length} cards, ${passes} passes`);
    // The cross-tenant probe runs only when named: an endpoint is never taken from the manifest, which names production.
    const own = process.env.ADMETOS_BENCH_OWN_TOKEN?.trim();
    const foreign = process.env.ADMETOS_BENCH_FOREIGN_TOKEN?.trim();
    const tenancy = typeof flags.mcp === "string" && own && foreign ? { endpoint: flags.mcp, own, foreign } : undefined;
    if (typeof flags.mcp === "string" && !tenancy) console.error("--mcp needs ADMETOS_BENCH_OWN_TOKEN and ADMETOS_BENCH_FOREIGN_TOKEN; the cross-tenant probe is skipped");
    const collected = await collect(browser, { url, config, cards, passes, outDir: out, log: (l) => console.log(`  ${l}`), tenancy });
    const extra = typeof flags.taste === "string" ? [scoreTaste(JSON.parse(readFileSync(flags.taste, "utf8"))).measure] : [];
    const assessment = assess({ collected, cards, registry: all, config, manifests, extraMeasures: extra });
    const map = JSON.parse(readFileSync(join(DATA, "product-map.json"), "utf8")) as ProductMap;
    const eco = ecosystemMeasures({
      cards: all,
      manifests: repoManifests(),
      states: collected.captures.flatMap((r) => r.states.map((s) => ({ product: productId, id: s.id, aria: s.aria }))),
      map,
      products: [productId],
    });
    const report = buildReport({
      product: config.name,
      url,
      at: new Date().toISOString(),
      assessment,
      model: { provider: settings.agent.provider, model: settings.agent.model, scored: false },
      notes: [
        `Held-out cards: ${registry.heldOut.length} declared, ${registry.heldOutCards.length} loaded.`,
        "The registry holds only this product's cards so far, so controls other products' jobs would use count as unused in Calm until their cards exist.",
      ],
    });
    writeReport(out, report, { ecosystem: { dimension: ecosystemDimension(eco.measures), measures: eco.measures, niche: eco.niche, secondWriters: eco.writers, keystones: eco.keystones, connectance: eco.connectance } });
    console.log("");
    console.log(markdown(report).split("\n").slice(0, 30).join("\n"));
    console.log(`\nreport: ${join(out, "report.md")}`);
    return report.score.status === "BLOCKED" ? 1 : 0;
  } finally {
    await browser.close();
  }
}

process.exitCode = await main();
