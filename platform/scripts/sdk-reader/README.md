# Offline SDK reference

Build an HTML file with no external runtime dependencies from `platform/`. Use the same checkout for the docs and the kit. Tools for rendering and testing stay outside the npm packages. Use Python 3.11 or later, Node 22.24 or 24 and pnpm 10.28.0. This is an offline engineering reference, separate from the marketing and product builds.

```sh
pnpm install --frozen-lockfile
pnpm sdk:check
work="$(mktemp -d)"
pnpm sdk:kit "$work/kit"
(cd "$work/kit/field-notes" && npm ci --offline --no-audit --no-fund --ignore-scripts)
python3 -m venv "$work/render"
"$work/render/bin/python" -m pip install --require-hashes --only-binary=:all: -r scripts/sdk-reader/requirements.txt
"$work/render/bin/python" -m pip check
"$work/render/bin/python" scripts/sdk-reader/build.py "$work/kit/field-notes" "$work/guide.html"
```

The renderer lock includes its transitive dependencies. Each entry accepts a specific pure Python wheel. Verify the release source before using the pins. For an isolated build, populate a trusted wheel directory separately, then add `--no-index --find-links /path/to/wheels` to both pip installs and use a reviewed npm cache with `--offline`.

Open `guide.html` in a browser. In **Create a project**, choose an id and a starter. The generated command shows a dry run until you supply a reviewed digest. Changing the selection clears the digest. In **Place membership checks**, change the population and the number of groups to compare directory assignments. Use the second control to compare the latency, volume and request count of three transports under the same workload. In **Place work during a rollout**, choose spare gates and a target. The packed planner calculates the feasible ranges for 8,192 recorded rows and verifies a proof for each shortfall. Use `/` to search, Enter to open the first match and Escape to dismiss. Raw schemas and evidence are local downloads. The placement inputs stay in the tab. The browser calculates new routes and small load examples with the installed JavaScript bundle. It reads the large population peaks from the independent census. Print the guide for the narrative chapters. The file browser, declaration explorer and live calculator are available in the HTML.

In **Read one busy job**, compare the 67 controlled workloads. Choose a second limit or inspect a withdrawal during the wait. Try the real timer comparison for a single caller and a burst of 64. Timings, individual intervals and counts come from archived installed builds.

In **Move a writer**, review the state of all three participants at nine points in the recovery test. Compare the 29 measured workloads, including message bytes in both directions, earlier copying and a round trip scenario. Only the scenario applies an assumed latency. **Verify a writer transfer** distinguishes observations from recovery assumptions.

## Verify and print

Optionally install Playwright and axe-core in a separate directory. Use a locally installed Chromium via `CHROMIUM_PATH` or install the version provided by Playwright. The script supplies the single HTML document to a new, offline, headless browser context. It never starts a server, accesses a logged-in browser profile or opens an external reference.

```sh
mkdir "$work/check"
cp scripts/sdk-reader/review/package.json scripts/sdk-reader/review/package-lock.json "$work/check/"
npm ci --prefix "$work/check" --no-fund --no-audit --ignore-scripts
export PLAYWRIGHT_MODULE="$work/check/node_modules/playwright"
export AXE_FILE="$work/check/node_modules/axe-core/axe.min.js"
export CHROMIUM_PATH="$(command -v chromium)"
export GUIDE_PYTHON="$work/render/bin/python"
"$GUIDE_PYTHON" -m pip install --require-hashes --only-binary=:all: -r scripts/sdk-reader/requirements-pdf.txt
"$GUIDE_PYTHON" -m pip check
node scripts/sdk-reader/check.mjs "$work/guide.html" "$work/guide.pdf"
```

The final PDF argument is optional. For a PDF the script uses pypdf from `GUIDE_PYTHON` (default `python3`) to look up each chapter in a first rendering. It adds page numbers to the cover and confirms every chapter link, bookmark location and the final page count in a second rendering before saving. Printing directly from the HTML leaves out the page locators. Without `AXE_FILE` the accessibility engine is skipped. The test covers all 48 chapter routes, both direct links to the webhook verification section at 320, 390, 820 and 1440 px, both color schemes, local links, sixteen first reads, 32 attachment transfers, 28 quota schedules, 49 grouped read results, 72 time and load comparisons, nine writer states, 29 transfer workloads, eleven catalog views, twelve setup histories, five overlapping deliveries, fourteen replacement populations, eight browser outcomes, 38 service histories, five gate assignments, 15 membership placements, 60 transport comparisons, every placement vector, reversible subdivision, a collision, a hot-home hold, four exact placement scenarios, all three activity series at one billion profiles, all recorded group categories, the depth-13 limit on the joint map, the single-wave and two-wave deployment peaks, six histories with price controls, keyboard navigation, search, copy, type-only re-exports, a downloaded file and back navigation. The accessibility pass uses WCAG 2.0 and 2.1 A/AA rules at the desktop and narrow dark layouts. Inspect actual renders, keyboard order, screen-reader behavior and the final PDF separately. Automated checks alone cannot establish accessibility conformance.

## What the builder verifies

- `collect.mjs` checks the exact installed entries and all declaration digests against the versioned inventory. The guide presents installed declarations, including type-only paths. It does not infer which API changes are safe.
- esbuild bundles only the installed placement, capacity, ordered interval and history code. Each of the four separate browser bundles must fit in 16 KiB. External dependencies, oversized bundles and unresolved exports fail the build. The guide verifies all eight placement vectors and matches the joint map to the recorded SDK review before enabling the reader. The interval control recomputes placement for 104 real keys from the synthetic census and compares its copy schedule with the recorded physical move. A separate control reads archived large migration windows after checking agreement between both SDK runtimes and the independent calculator. The map and timeline compute from the retained two-level histograms. The timeline repeats six recorded histories with the installed SDK. At the recorded prices, it compares decisions and totals for all four policies with the archived results. The rolling deployment panel independently computes reservation peaks for two fixed waves and checks them against the SDK review.
- `build.py` renders the versioned Markdown, rejects unresolved links, embeds the JSON files, Inter font and Admetos corner engine, and includes the associated licence texts. The inline script is pinned by its content hash. Rebuild after editing the source.
- The local application SDK archives and generated guide have no publishing identity or release attestation. Produce the reader from trusted source and matched packages. Keep the source revision and checksums with the file.
