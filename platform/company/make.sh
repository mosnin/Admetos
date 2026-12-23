set -eu
cd "$(dirname "$0")"
out=dist
mkdir -p "$out"
cp src/*.webp marks/*.svg account/poggle.png admetos.png inter.woff2 squircle-LICENSE.txt Bklit-LICENSE.txt Inter-LICENSE.txt src/company.css "$out/"
./node_modules/.bin/tailwindcss -i ./src/styles.css -o "$out/chart.css" --minify
./node_modules/.bin/esbuild src/company.tsx --loader:.glsl=text --bundle --minify --target=safari16,chrome110 --jsx=automatic --keep-names --outfile="$out/company.js" --legal-comments=inline
if [ "${1:-}" = "preview" ]; then
  mkdir -p preview
  (cd ../access/login && node build.mjs)
  cp -R dist/. preview/
  cp example/index.html preview/
  ./node_modules/.bin/esbuild example/company.ts --loader:.glsl=text --bundle --minify --outfile=preview/example.js
  node example/entry.mjs
fi
if [ "${1:-}" = "accounts" ]; then
  dest=../apps/accounts/public/assets/company
  mkdir -p "$dest"
  cp dist/*.webp dist/*.svg dist/{company.js,company.css,chart.css,poggle.png,admetos.png,inter.woff2,squircle-LICENSE.txt,Bklit-LICENSE.txt,Inter-LICENSE.txt} "$dest/"
fi
