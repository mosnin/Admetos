# Offline Rust handbook

Build from the matching `platform/` checkout. This produces one HTML file with the examples, design notes, API, source viewer and placement explorer. It uses the existing documentation build locks in [sdk-reader](../sdk-reader/README.md). The handbook does not need npm, Python or an internet connection to read. Open the HTML in a browser with JavaScript enabled for search, code, controls and chapter navigation. See the adjacent PDF for a static alternative.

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

- The basic run checks all five Job Desk decisions, a shared home, demand concentration, API lookup, source highlighting, search and the narrow layout. It checks displayed examples and recorded placement results. For native execution, use the [Rust checks](../../rust/checks/README.md).
- `--verify` opens each of the 14 chapters at multiple widths from 320 to 1,340 pixels. It exercises all 161 API entries, filter states, keyboard actions and the search dialog. It runs the selected axe-core WCAG A and AA checks in light and dark modes. Review reading order, assistive technology and printed output manually as well.
- `--views` saves screenshots for inspection. `--print` uses the shared [print index](../sdk-reader/print-index.py) on a first PDF, inserts page numbers in the cover, and verifies the final chapter destinations, bookmarks and page count before saving `guide.pdf`. The PDF includes an API index. Full signatures, highlighted implementations and interactive controls stay in the HTML.

## Updating the evidence

The builder checks the 154-file native digest, logo and font bytes. It matches declarations against the API inventory and rejects missing chapter links. It escapes embedded JSON and hashes the inline script and stylesheet in the page policy. These checks detect drift relative to trusted inputs. They do not authenticate a download.

For another release, review the paths, inventories, schema, examples and results together. Review both the interface and the underlying Rust tests before updating any pin. Rebuild in two clean directories, compare the HTML digests, then review the interactive and print editions. Keep compiler reports, internal product observations and authorization records outside this handbook.
