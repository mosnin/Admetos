# @admetos/benchmark

The benchmark harness specified in `docs/benchmark.md`: one general benchmark, twelve product dimensions and the
ecosystem dimension, scored from job cards against a running preview, with every finding a work order ranked by how
much fixing it raises the score.

```bash
pnpm benchmark --url http://localhost:5173 --product drive          # five passes, report in benchmark-report/drive
pnpm benchmark --url ... --product drive --heldout <file> --out <dir> --taste <review.json>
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
| Products: the preview's acts and manifests | `data/products/*.json` |
| Mutation suite: a fixture product with each deliberate regression | `test/mutations.test.ts`, `test/fixture/app.ts` |

Held-out cards are declared in the registry by id and hash only. Their contents live in a file outside the repository,
passed with `--heldout` or `BENCHMARK_HELDOUT`, and are checked against the committed hash when loaded.

The browser tests need Playwright and Chromium; without them they are skipped and the rest of the suite runs offline.
The Craft detectors are ported from Heat Ray's product eval (overkill-team, `scripts/evals/`).
