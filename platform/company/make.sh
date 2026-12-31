#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
node ../apollo/prepare.mjs
out=dist
mkdir -p "$out"
cp marks/*.svg account/poggle.png admetos.png src/company.css ../licenses/Bencho-MIT.txt "$out/"
./node_modules/.bin/esbuild src/company.tsx --bundle --minify --target=safari16,chrome110 --jsx=automatic --keep-names --outfile="$out/company.js" --legal-comments=inline
if [ "${1:-}" = "preview" ]; then
  mkdir -p preview
  cp dist/*.svg dist/{company.js,company.css,poggle.png,admetos.png,Bencho-MIT.txt} preview/
  cp ../apps/accounts/public/assets/apollo.css preview/
  cp -R ../apps/accounts/public/assets/fonts preview/
  cp example/index.html preview/
  ./node_modules/.bin/esbuild example/company.ts --bundle --minify --outfile=preview/example.js
fi
if [ "${1:-}" = "accounts" ]; then
  dest=../apps/accounts/public/assets/company
  mkdir -p "$dest"
  cp dist/*.svg dist/{company.js,company.css,poggle.png,admetos.png,Bencho-MIT.txt} "$dest/"
fi
