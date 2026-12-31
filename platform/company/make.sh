set -eu
cd "$(dirname "$0")"
if [ "${1:-}" = "accounts" ]; then
  node ../apps/web/scripts/build-feedback.mjs
else
  node ../apps/web/scripts/apollo.mjs
fi
out=dist
mkdir -p "$out"
cp marks/*.svg account/poggle.png admetos.png ../licenses/Bencho-MIT.txt Bklit-LICENSE.txt Inter-LICENSE.txt "$out/"
./node_modules/.bin/tailwindcss -i ./src/styles.css -o "$out/chart.css" --minify
./node_modules/.bin/esbuild src/company.tsx --alias:react=./node_modules/react --alias:react-dom=./node_modules/react-dom --bundle --minify --target=safari16,chrome110 --jsx=automatic --keep-names --outfile="$out/company.js" --legal-comments=inline
cat ../apps/web/.apollo/build/surfaces.css src/company.css src/library.css >> "$out/company.css"
if [ "${1:-}" = "preview" ]; then
  mkdir -p preview
  cp -R dist/. preview/
  cp example/index.html preview/
  cp ../apps/web/.apollo/build/theme.css preview/
  cp ../apps/web/.apollo/apps/orbit/public/fonts/{Inter*,GeistMono*}.woff2 preview/
  ./node_modules/.bin/esbuild example/company.ts --bundle --minify --outfile=preview/example.js
fi
if [ "${1:-}" = "accounts" ]; then
  dest=../apps/accounts/public/assets/company
  mkdir -p "$dest"
  cp dist/*.svg dist/{company.js,company.css,chart.css,poggle.png,admetos.png,Bklit-LICENSE.txt,Inter-LICENSE.txt,Bencho-MIT.txt} "$dest/"
fi
