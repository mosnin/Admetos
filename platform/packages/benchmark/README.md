# @admetos/benchmark

The benchmark harness specified in `docs/benchmark.md`: one general benchmark, twelve product dimensions and the
ecosystem dimension, scored from job cards against a running preview, with every finding a work order ranked by how
much fixing it raises the score.

```bash
pnpm benchmark --url http://localhost:5173 --product drive          # five passes, report in benchmark-report/drive
pnpm benchmark --url ... --product drive --heldout <file> --out <dir> --taste <review.json>
ADMETOS_BENCH_OWN_TOKEN=... ADMETOS_BENCH_FOREIGN_TOKEN=... pnpm benchmark --url ... --product drive --mcp <preview MCP endpoint>
node packages/benchmark/src/cli.ts hash                              # re-hash in-repo cards after an edit
```

The report (`report.json`, `report.md`, `shots/`) is written to `--out`; keep it out of the repository.

| Part | Where |
|---|---|
| Scoring core: limit ratios, smoothed defect measures, geometric means, gates, work orders | `src/score.ts` |
| Noise band: 95% bootstrap over five baseline runs, a fall counts only if the re-run repeats it | `src/noise.ts` |
| Job cards, the registry and held-out cards, decision counts derived from persona fixtures | `src/jobs.ts`, `data/jobs.json` |
| Browser runner: scripted runs on a throttled phone, captures at 1440 and 375 in both themes, axe, the Craft detectors | `src/browser/` |
| The stranger agent: provider-neutral interface, pinned model, offline stub | `src/agent.ts`, `data/benchmark.config.json` |
| Ecosystem: niche separation, keystones, connectance denominators, identity | `src/ecosystem.ts`, `data/product-map.json` |
| Taste: two reviewers, seven gates, Cohen's kappa | `src/taste.ts`, `rubric/taste.md` |
| Products: the preview's acts and manifests; an irreversible act declares the confirmation the probe cancels | `data/products/*.json` |
| Cross-tenant probe: an agent of another org calls every MCP tool on the first org's records | `src/tenancy.ts` |
| Mutation suite: a fixture product with each deliberate regression | `test/mutations.test.ts`, `test/fixture/app.ts` |

Held-out cards are declared in the registry by id and hash only. Their contents live in a file outside the repository,
passed with `--heldout` or `BENCHMARK_HELDOUT`, and are checked against the committed hash when loaded.

The cross-tenant probe runs only with `--mcp` and both tokens: the endpoint is never taken from a manifest, which
names production, and a write that is not refused lands on the first org's data. Point it at a preview.
A refusal counts only once the other org's agent has finished the handshake and made a call it is entitled to, and
only an explicit refusal of access (401, 403, 404, or a tool error such as `not_found` or `forbidden`) counts; a 5xx or
an internal error is not evidence either way. A leak the probe found is reported even if the probe stopped later.
Every answer the other org's agent gets, its own catalog and baseline read included, is searched for the first org's
records by URN and by bare id, and a tool whose record arguments are optional is called naming none and naming one.

Craft is reported as "not comparable: placeholder icons" when the pages drew the stand-ins a build without the
Jiggicons key makes (marked `data-icon-placeholder` by `scripts/sync-jiggicons.mjs`); a number from such a build would
describe the placeholders, not the product.

The browser tests need Playwright and Chromium; without them they are skipped and the rest of the suite runs offline.
The Craft detectors are ported from Heat Ray's product eval (overkill-team, `scripts/evals/`).
