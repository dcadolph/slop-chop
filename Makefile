BINARY  := slop-chop
MODULE  := github.com/dcadolph/slop-chop
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -ldflags "-X $(MODULE)/cmd.version=$(VERSION)"

GO ?= go

# GOBIN is where "go install" drops the binary. Fall back to GOPATH/bin.
GOBIN := $(shell $(GO) env GOBIN)
ifeq ($(GOBIN),)
GOBIN := $(shell $(GO) env GOPATH)/bin
endif

.DEFAULT_GOAL := help
.PHONY: build install uninstall test cover vet lint fmt tidy clean wasm obsidian obsidian-repo npm-package vscode worker site site-deploy mcpb server-json check-versions help

## build: compile the binary into the repo root with the version stamped
build:
	$(GO) build $(LDFLAGS) -o $(BINARY) .

## install: install the binary into GOBIN with the version stamped
install:
	$(GO) install $(LDFLAGS) .

## uninstall: remove the installed binary from GOBIN
uninstall:
	rm -f $(GOBIN)/$(BINARY)

## test: run the full test suite
test:
	$(GO) test ./...

## cover: run tests and write a coverage profile
cover:
	$(GO) test -coverprofile=coverage.out ./...
	$(GO) tool cover -func=coverage.out

## vet: run go vet
vet:
	$(GO) vet ./...

## lint: run golangci-lint (must be installed separately)
lint:
	golangci-lint run

## fmt: format all Go source
fmt:
	$(GO) fmt ./...

## tidy: sync go.mod and go.sum
tidy:
	$(GO) mod tidy

## wasm: build the browser engine and its JS glue into docs/assets
wasm:
	GOOS=js GOARCH=wasm $(GO) build -trimpath -buildvcs=false -ldflags "-s -w -X main.version=$(VERSION)" -o docs/assets/slop-chop.wasm ./wasm
	cp "$(shell $(GO) env GOROOT)/lib/wasm/wasm_exec.js" docs/assets/wasm_exec.js

## obsidian: build the self-contained Obsidian plugin into obsidian/dist. The engine is
## gzipped and inlined as base64, since the community installer only downloads main.js
## and Obsidian Sync caps a plugin file at 5 MB. The Go glue becomes a function, so the
## plugin can run it inside a worker, and the bundle needs no filesystem access.
obsidian: wasm
	mkdir -p obsidian/dist obsidian/engine
	cp docs/assets/wasm_exec.js obsidian/engine/wasm_exec.js
	gzip -9 -n -c docs/assets/slop-chop.wasm > obsidian/engine/slop-chop.wasm.gz
	test -d obsidian/node_modules/esbuild || npm ci --prefix obsidian
	npm run build --prefix obsidian
	cp obsidian/main.js obsidian/manifest.json obsidian/versions.json obsidian/styles.css obsidian/dist/

# PLUGIN_REPO is a checkout of the public plugin repo, which obsidian-repo fills.
PLUGIN_REPO ?= build/obsidian-repo

## obsidian-repo: stage the plugin repo into PLUGIN_REPO: the plugin source, the packed
## engine, and the Go source it was built from. Obsidian reviews that repo and runs its
## "npm run build", so it must build the released main.js with nothing from this one.
obsidian-repo: obsidian
	GO="$(GO)" sh obsidian/stage.sh "$(PLUGIN_REPO)"

## npm-package: build the wasm engine and stage it into the npm package
npm-package: wasm
	mkdir -p npm/engine
	cp docs/assets/slop-chop.wasm npm/engine/slop-chop.wasm
	cp docs/assets/wasm_exec.js npm/engine/wasm_exec.js

## vscode: build the wasm engine and stage it into the VS Code extension, which runs it
## in-process so the extension needs no binary on the PATH
vscode: wasm
	mkdir -p vscode/engine
	cp docs/assets/slop-chop.wasm vscode/engine/slop-chop.wasm
	cp docs/assets/wasm_exec.js vscode/engine/wasm_exec.js

## worker: build the wasm engine and stage it into the hosted API worker
worker: wasm
	mkdir -p worker/engine
	cp docs/assets/slop-chop.wasm worker/engine/slop-chop.wasm
	cp docs/assets/wasm_exec.js worker/engine/wasm_exec.js

## site: build the documentation site into site/ with a freshly built engine
site: wasm
	mkdocs build --strict

## site-deploy: build the site and publish it to the Worker that serves slop-chop.com
site-deploy: site
	npx -y wrangler@4 deploy --config wrangler.site.jsonc

## mcpb: build one MCP bundle per platform into dist/. A bundle is a zip holding the
## binary and a manifest, which is how the MCP registry takes a compiled server: it indexes
## metadata only, so the artifact has to live on a GitHub release and be named by URL and
## hash. MCPB_VERSION defaults to the version the other surfaces carry.
MCPB_VERSION ?= $(shell sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' npm/package.json | head -1)

mcpb:
	@set -eu; \
	rm -rf build/mcpb dist/*.mcpb; \
	mkdir -p build/mcpb dist; \
	for target in darwin/amd64 darwin/arm64 linux/amd64 linux/arm64 windows/amd64 windows/arm64; do \
		os=$${target%%/*}; arch=$${target##*/}; \
		bin=slop-chop; ext=""; \
		if [ "$$os" = windows ]; then bin=slop-chop.exe; ext=".exe"; fi; \
		work=build/mcpb/$$os-$$arch; mkdir -p $$work/server; \
		GOOS=$$os GOARCH=$$arch $(GO) build -trimpath \
			-ldflags "-s -w -X $(MODULE)/cmd.version=$(MCPB_VERSION)" \
			-o $$work/server/$$bin .; \
		cp docs/assets/icon-512.png $$work/icon.png; \
		printf '%s\n' \
			'{' \
			'  "manifest_version": "0.3",' \
			'  "name": "slop-chop",' \
			'  "display_name": "slop-chop",' \
			'  "version": "$(MCPB_VERSION)",' \
			'  "description": "Find and remove the writing patterns a profile lists. Deterministic rules, model rewrite opt-in.",' \
			'  "author": { "name": "dcadolph", "url": "https://github.com/dcadolph" },' \
			'  "homepage": "https://slop-chop.com",' \
			'  "documentation": "https://github.com/dcadolph/slop-chop/blob/main/docs/MCP.md",' \
			'  "license": "MIT",' \
			'  "icon": "icon.png",' \
			'  "server": {' \
			'    "type": "binary",' \
			"    \"entry_point\": \"server/$$bin\"," \
			'    "mcp_config": {' \
			"      \"command\": \"server/$$bin\"," \
			'      "args": ["mcp"],' \
			'      "env": {}' \
			'    }' \
			'  }' \
			'}' > $$work/manifest.json; \
		( cd $$work && zip -qr "../../../dist/slop-chop-mcp_$(MCPB_VERSION)_$${os}_$${arch}.mcpb" manifest.json icon.png server ); \
	done; \
	echo "built $$(ls dist/*.mcpb | wc -l | tr -d ' ') bundle(s) in dist/"

## server-json: write server.json from the bundles attached to the release, naming each by
## its URL and SHA-256. The hashes come from the published artifacts rather than a local
## rebuild, because a rebuild is not bit-identical to the one CI produced and clients
## verify the hash before installing. Hashing a local copy ships an entry that fails every
## install. Run it after the release is published.
server-json:
	@set -eu; \
	ver="$(MCPB_VERSION)"; \
	tmp=$$(mktemp -d); \
	trap 'rm -rf "$$tmp"' EXIT; \
	gh release download "v$$ver" --pattern '*.mcpb' --dir "$$tmp" >/dev/null 2>&1 || { \
		echo "no .mcpb assets on release v$$ver: cut the release first"; exit 1; }; \
	test -n "$$(ls $$tmp/*.mcpb 2>/dev/null)" || { echo "release v$$ver has no bundles"; exit 1; }; \
	{ \
		printf '%s\n' '{'; \
		printf '  "$$schema": "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",\n'; \
		printf '  "name": "io.github.dcadolph/slop-chop",\n'; \
		printf '  "title": "slop-chop",\n'; \
		printf '  "description": "Find and remove the writing patterns a profile lists. Deterministic rules, model rewrite opt-in.",\n'; \
		printf '  "repository": { "url": "https://github.com/dcadolph/slop-chop", "source": "github" },\n'; \
		printf '  "websiteUrl": "https://slop-chop.com",\n'; \
		printf '%s\n' '  "icons": [' \
			'    { "src": "https://slop-chop.com/assets/icon.png", "mimeType": "image/png", "sizes": ["256x256"] },' \
			'    { "src": "https://slop-chop.com/assets/icon-512.png", "mimeType": "image/png", "sizes": ["512x512"] }' \
			'  ],'; \
		printf '  "version": "%s",\n' "$$ver"; \
		printf '  "packages": [\n'; \
		first=1; \
		for f in $$tmp/*.mcpb; do \
			sha=$$(shasum -a 256 "$$f" | cut -d" " -f1); \
			if [ $$first -eq 0 ]; then printf ',\n'; fi; first=0; \
			printf '    {\n'; \
			printf '      "registryType": "mcpb",\n'; \
			printf '      "identifier": "https://github.com/dcadolph/slop-chop/releases/download/v%s/%s",\n' "$$ver" "$$(basename $$f)"; \
			printf '      "version": "%s",\n' "$$ver"; \
			printf '      "fileSha256": "%s",\n' "$$sha"; \
			printf '      "transport": { "type": "stdio" }\n'; \
			printf '    }'; \
		done; \
		printf '\n  ]\n}\n'; \
	} > server.json; \
	echo "server.json written from the v$$ver release assets ($$(ls $$tmp/*.mcpb | wc -l | tr -d ' ') bundles)"

## check-versions: every shipped surface must name one version, including the ones a
## stranger reads before installing anything: the plugin manifest and the pre-commit rev
## in the install snippets. The plugin sat at 0.10.0 for twenty-nine minor releases because
## nothing checked it, which told every visitor the project was abandoned. The release fails its
## README pin check when these drift, and OpenVSX looks for a vsix named from the tag, so
## a surface left behind silently misses its publish. The Obsidian manifest and the npm
## package are rewritten from the tag during the release and are checked here anyway, so
## the committed tree never disagrees with itself.
check-versions:
	@set -eu; \
	pin=$$(grep -oE 'dcadolph/slop-chop@v[0-9]+\.[0-9]+\.[0-9]+' README.md | head -1 | sed 's/.*@v//'); \
	if [ -z "$$pin" ]; then echo "README.md names no action version"; exit 1; fi; \
	fail=0; \
	pins=$$(grep -oE 'dcadolph/slop-chop@v[0-9]+\.[0-9]+\.[0-9]+' README.md | sort -u | wc -l | tr -d ' '); \
	if [ "$$pins" != "1" ]; then echo "README.md pins more than one version"; fail=1; fi; \
	badge=$$(grep -oE 'img.shields.io/badge/release-v[0-9]+\.[0-9]+\.[0-9]+' README.md | sed 's/.*release-v//'); \
	if [ "$$badge" != "$$pin" ]; then echo "README.md release badge names v$$badge, README pins $$pin"; fail=1; fi; \
	for f in npm/package.json vscode/package.json obsidian/manifest.json; do \
		v=$$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' $$f | head -1); \
		if [ "$$v" != "$$pin" ]; then echo "$$f is $$v, README pins $$pin"; fail=1; fi; \
	done; \
	v=$$(sed -n 's/^version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' jetbrains/build.gradle.kts | head -1); \
	if [ "$$v" != "$$pin" ]; then echo "jetbrains/build.gradle.kts is $$v, README pins $$pin"; fail=1; fi; \
	if ! grep -q "\"$$pin\"[[:space:]]*:" obsidian/versions.json; then \
		echo "obsidian/versions.json has no entry for $$pin"; fail=1; fi; \
	if [ -f server.json ]; then \
		v=$$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' server.json | head -1); \
		if [ "$$v" != "$$pin" ]; then echo "server.json is $$v, README pins $$pin"; fail=1; fi; \
		if grep -q "download/v$$pin/" server.json; then :; else \
			echo "server.json names release URLs for a different version than v$$pin"; fail=1; fi; \
	fi; \
	v=$$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' .claude-plugin/plugin.json | head -1); \
	if [ "$$v" != "$$pin" ]; then echo ".claude-plugin/plugin.json is $$v, README pins $$pin"; fail=1; fi; \
	for f in .pre-commit-hooks.yaml integrations/README.md; do \
		bad=$$(grep -oE "rev: v[0-9]+\.[0-9]+\.[0-9]+" $$f | grep -v "rev: v$$pin" || true); \
		if [ -n "$$bad" ]; then echo "$$f pins $$bad, README pins v$$pin"; fail=1; fi; \
	done; \
	if [ "$$fail" != "0" ]; then \
		echo "every shipped surface must name $$pin before the tag is cut"; exit 1; fi; \
	echo "every shipped surface names $$pin"

## clean: remove the built binary, wasm artifacts, and coverage profile
clean:
	rm -f $(BINARY) coverage.out docs/assets/slop-chop.wasm docs/assets/wasm_exec.js
	rm -rf obsidian/dist obsidian/main.js obsidian/engine vscode/engine build dist server.json

## help: list available targets
help:
	@grep -E '^## ' $(MAKEFILE_LIST) | sed 's/^## //' | awk -F': ' '{printf "  \033[36m%-10s\033[0m %s\n", $$1, $$2}'
