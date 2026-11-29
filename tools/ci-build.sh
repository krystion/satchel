#!/bin/sh
# Full build, run by `npm run build` on GitHub Actions:
# download the articles, build the index, check retrieval, fetch the model
# runtime, assemble dist/, then run the offline browser tests into dist/proof.
set -eu

python3 tools/fetch_corpus.py --workers 8 --out raw
node --max-old-space-size=8192 tools/build-index.mjs raw data
mkdir -p proof
node tools/eval.mjs data > proof/retrieval.json
head -c 300 proof/retrieval.json; echo
sh tools/fetch_vendor.sh vendor

rm -rf dist
mkdir -p dist/proof
cp index.html proof.html app.css app.js engine.js worker.js search-core.js sw.js manifest.webmanifest .nojekyll dist/
cp -r icons data vendor dist/
du -sh dist dist/data dist/vendor

if [ "${SATCHEL_E2E:-1}" = 1 ]; then
  npx playwright install --with-deps chromium webkit || true
  SITE=dist node tests/e2e.mjs chromium light 10 || true
  SITE=dist node tests/e2e.mjs webkit light 6 || true
  SITE=dist node tests/e2e.mjs chromium full 6 || true
fi
node -e '
const fs = require("fs");
const f = fs.readdirSync("proof");
fs.writeFileSync("proof/index.json", JSON.stringify({
  runs: f.filter((x) => /^run-.*\.json$/.test(x)),
  shots: f.filter((x) => x.endsWith(".png")),
  updated: new Date().toISOString(),
}));'
cp proof/* dist/proof/
ls -la dist/proof
