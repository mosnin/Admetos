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
cp ../apps/web/.apollo/build/theme.css "$out/company.css"
./node_modules/.bin/esbuild src/company.tsx --alias:react=./node_modules/react --alias:react-dom=./node_modules/react-dom --bundle --minify --target=safari16,chrome110 --jsx=automatic --keep-names --outfile="$out/company.js" --legal-comments=inline
if [ "${1:-}" = "preview" ]; then
  mkdir -p preview
  cp -R dist/. preview/
  cp example/index.html preview/
  cp -R ../apps/web/.apollo/apps/orbit/public/{fonts,sounds} preview/
  ./node_modules/.bin/esbuild example/company.ts --bundle --minify --outfile=preview/example.js
fi
if [ "${1:-}" = "accounts" ]; then
  dest=../apps/accounts/public/assets/company
  mkdir -p "$dest"
  cp dist/*.svg dist/{company.js,company.css,poggle.png,admetos.png,Bklit-LICENSE.txt,Inter-LICENSE.txt,Bencho-MIT.txt} "$dest/"
fi
