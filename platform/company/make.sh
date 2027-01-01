#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [ "${1:-}" = "accounts" ]; then
  node ../apps/web/scripts/build-feedback.mjs
else
  node ../apollo/build.mjs company
fi
assets=../apps/accounts/public
mkdir -p dist
cp -R "$assets/assets/company/." dist/
cp ../licenses/{Apollo-Apache-2.0,Bencho-MIT}.txt dist/
if [ "${1:-}" = "preview" ]; then
  mkdir -p preview
  cp -R "$assets/assets/company/." preview/
  cp ../licenses/{Apollo-Apache-2.0,Bencho-MIT}.txt preview/
  cp -R "$assets/fonts" "$assets/sounds" preview/
  cp example/index.html admetos.png preview/
  ./node_modules/.bin/esbuild example/company.ts --bundle --minify --outfile=preview/example.js
fi
