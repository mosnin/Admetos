# Offline Rust handbook

Build from the matching `platform/` checkout. This produces one HTML file with the examples, design decisions, API comparison, source browser, placement explorer and 336 recorded read cases. It uses the existing documentation build locks in [sdk-reader](../sdk-reader/README.md). The handbook does not need npm, Python or an internet connection to read. Open the HTML in a browser with JavaScript enabled for search, code, controls and chapter navigation. See the adjacent PDF for a static alternative.

## Follow an operation

- Search for `@admetos/sdk/auth` or open `#imports/@admetos/sdk/auth`. Select a responsibility to narrow the 59 TypeScript and Python entries. The starting point and limits come directly from the reviewed language table. A source link alone does not indicate native support.
- Select **Explore authority** to open the compilation boundary. Follow its direct prerequisites or see which builds require it. The checked plan also lists indirect dependencies, allowed external crates and the stricter ledger and owner checks. Select **Open test or example** to read the source.
- From `#layers/application`, follow the isolated owner check to see what the transaction can use without MCP or the admission gate. The graph describes compile-time permissions. The system context in the same chapter explains request order.
- For `@admetos/sdk/geometry`, start with the standalone library and its placement test. Its production library has no dependencies on the SDK. Go to `#reads/273` to compare a held request when its closing clock fails.

Use **Link to this import** or **Link to this boundary** to navigate to the selected entry. Share the fragment with a colleague who has the matching handbook. Keep local machine paths private. On small screens a table that overflows its column takes keyboard focus. Use the left and right arrow keys to scroll it. Without scripts the chapters and tables remain readable. Use the PDF for the static API index.

## Build a local copy

Use a private empty directory, Python 3.11 or newer and the checked-out reference files. Authenticate the checkout independently before building. The build does not need Cargo, npm or the product environment.

```sh
out="$(mktemp -d)"
python3 -m venv "$out/render"
export GUIDE_PYTHON="$out/render/bin/python"
"$GUIDE_PYTHON" -m pip install --require-hashes --only-binary=:all: -r scripts/sdk-reader/requirements.txt
"$GUIDE_PYTHON" -m pip check
"$GUIDE_PYTHON" -IB scripts/rust-reader/build.py "$out/index.html"
```

For an unpacked, verified native preview, keep the builder from the same platform revision. Add `--platform /path/to/extracted/platform --assets apps/accounts/public` to the last command. The preview carries the native tree and the documents it needs. The builder, font and product mark stay in the platform checkout. Only the named source files are included. Build with a trusted checkout in a directory where others cannot change the inputs during the build.

## Review and print

Use Node 22.24 or 24 and an installed Chromium. Continue with the same output directory.

```sh
"$GUIDE_PYTHON" -m pip install --require-hashes --only-binary=:all: -r scripts/sdk-reader/requirements-pdf.txt
"$GUIDE_PYTHON" -m pip check
mkdir "$out/tools"
cp scripts/sdk-reader/review/package*.json "$out/tools/"
npm ci --prefix "$out/tools" --no-fund --no-audit --ignore-scripts
export NODE_PATH="$out/tools/node_modules"
export CHROMIUM="$(command -v chromium)"
node scripts/rust-reader/check.mjs "$out/index.html" --views --print --verify
```

Package installation needs approved package caches or access to the registries. The reader check uses fresh local browser storage and a single document supplied in memory. It starts no server and treats an attempted network request, an unexpected download, a browser error or a layout overflow as a test failure. The output directory receives the observations and any requested images or PDF. Use a new directory to produce another edition.

- The basic run checks all five Job Desk decisions, a shared home, demand concentration, the import and dependency controls, API lookup, source highlighting, search and the narrow layout. It checks displayed examples and recorded placement results. For native execution, use the [Rust checks](../../rust/checks/README.md).
- `--verify` opens each of the 21 chapters at multiple widths from 320 to 1,340 pixels. It exercises all 165 API entries, the nine new or extended declarations, every pair of recorded read outcomes, all 13 boundaries, all 59 language mappings, filter states, keyboard scrolling, chapter access without scripts and the search dialog. It runs the selected axe-core WCAG A and AA checks in light and dark modes. Review reading order, assistive technology and printed output manually as well.
- `--views` saves screenshots for inspection. `--print` uses the shared [print index](../sdk-reader/print-index.py) on a first PDF, inserts page numbers in the cover, and verifies the final chapter destinations, bookmarks and page count before saving `guide.pdf`. The PDF includes an API index. Full signatures, highlighted implementations and interactive controls stay in the HTML.

## Updating the evidence

The builder checks the 174-file native digest, logo and font bytes. It labels the handbook with the application SDK release and checks the four application documents as a set. Mixing references from the primary and launch archives stops the build. From `platform`, use `sha256sum docs/sdk/v1/{README.md,api.json,interop.json,python-api.json} | sha256sum` in Bash to reproduce the input digest for review. The source packer also checks the entire documents and schemas trees at the same release. It matches declarations against the API inventory and rejects missing chapter links. It escapes embedded JSON and hashes the inline script and stylesheet in the page policy. These checks detect drift relative to trusted inputs. They do not authenticate a download.

Run `python3 -IBS scripts/rust-reader/edition.py` from `platform` to compare the reviewed file list with the tracked tree. To consider a change, inspect the full diff first. Use `--candidate` to print additions, removals and a proposed digest for tracked files. The tool writes nothing. Update [the list](native-files.txt) and [the edition](edition.py) only after checking the paths and the proposed release. Untracked files never enter the rendered source set by discovery.

For another release, review the paths, inventories, schema, examples and results together. Review both the interface and the underlying Rust tests before updating any pin. Rebuild in two clean directories, compare the HTML digests, then review the interactive and print editions. Keep compiler reports, internal product observations and authorization records outside this handbook.
