#!/bin/sh
# Stages the public plugin repo into the directory given as $1, after make obsidian. It replaces
# only what it owns there, so the repo keeps its license, workflow, and history.
set -eu

out=${1:?usage: stage.sh <plugin repo>}
go=${GO:-go}
cd "$(dirname "$0")/.."
mkdir -p "$out"
out=$(cd "$out" && pwd)

rm -rf "$out/src" "$out/engine" "$out/pictures" "$out/main.js"
mkdir -p "$out/engine/go"
cp -R obsidian/src "$out/src"
cp obsidian/esbuild.config.mjs obsidian/package-lock.json obsidian/manifest.json \
  obsidian/versions.json obsidian/styles.css "$out/"
cp obsidian/engine/wasm_exec.js obsidian/engine/slop-chop.wasm.gz "$out/engine/"
cp -R obsidian/store/. "$out/"

# The tests stay in this repo, where the binary they compare against is built.
jq 'del(.scripts.test)' obsidian/package.json > "$out/package.json"
printf '%s\n' /node_modules/ /main.js /engine/runtime.js /engine/payload.js > "$out/.gitignore"

# Every Go file the engine is built from, and no other. They need no module but their own.
module=$($go list -m)
GOOS=js GOARCH=wasm $go list -deps -f '{{if not .Standard}}{{$p := .ImportPath}}{{range .GoFiles}}{{$p}}/{{.}}
{{end}}{{range .EmbedFiles}}{{$p}}/{{.}}
{{end}}{{end}}' ./wasm | sed -n "s#^$module/##p" | while read -r file; do
  mkdir -p "$out/engine/go/$(dirname "$file")"
  cp "$file" "$out/engine/go/$file"
done
printf 'module %s\n\ngo %s\n' "$module" "$($go list -m -f '{{.GoVersion}}')" > "$out/engine/go/go.mod"
$go env GOVERSION | sed 's/^go//' > "$out/engine/go/.go-version"
