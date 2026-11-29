#!/bin/sh
# Copy the llama.cpp WebAssembly runtime (wllama, MIT) into vendor/ so the app
# can run the model with no network. Writes vendor/files.json for the offline cache.
set -eu
V=3.13.0
DEST=${1:-vendor}
TMP=$(mktemp -d)
cd "$TMP"
npm pack --silent "@wllama/wllama@$V" "@wllama/wllama-compat@$V" >/dev/null
mkdir a b
tar xzf wllama-wllama-$V.tgz -C a
tar xzf wllama-wllama-compat-$V.tgz -C b
cd - >/dev/null
rm -rf "$DEST"
mkdir -p "$DEST/wllama/wasm" "$DEST/wllama-compat/wasm"
cp "$TMP/a/package/esm/index.js" "$DEST/wllama/index.js"
cp "$TMP/a/package/esm/wasm/wllama.wasm" "$DEST/wllama/wasm/wllama.wasm"
cp "$TMP/a/package/LICENCE" "$DEST/wllama/LICENCE"
cp "$TMP/b/package/wasm/wllama.js" "$DEST/wllama-compat/wasm/wllama.js"
cp "$TMP/b/package/wasm/wllama.wasm" "$DEST/wllama-compat/wasm/wllama.wasm"
rm -rf "$TMP"
node -e '
const fs = require("fs"), path = require("path");
const root = process.argv[1], out = [];
const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : out.push([path.relative(root, p), fs.statSync(p).size]); } };
walk(root);
fs.writeFileSync(path.join(root, "files.json"), JSON.stringify(out.filter(([f]) => f !== "files.json")));
console.log(out);
' "$DEST"
