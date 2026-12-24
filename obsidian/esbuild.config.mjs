/* Builds main.js, the one file the plugin ships. It needs engine/wasm_exec.js, the Go runtime,
   and engine/slop-chop.wasm.gz, the rules engine. The packed engine goes in byte for byte, so the
   same files always build the same main.js. */
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const engine = new URL("./engine/", import.meta.url);

const glue = await readFile(new URL("wasm_exec.js", engine), "utf8");
await writeFile(new URL("runtime.js", engine), `module.exports = function () {\n${glue}};\n`);

const packed = await readFile(new URL("slop-chop.wasm.gz", engine));
await writeFile(new URL("payload.js", engine), `module.exports = "${packed.toString("base64")}";\n`);

await build({
  absWorkingDir: fileURLToPath(new URL(".", import.meta.url)),
  entryPoints: ["src/main.js"],
  outfile: "main.js",
  bundle: true,
  minify: true,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  external: ["obsidian", "@codemirror/state", "@codemirror/view"],
  logLevel: "warning",
  banner: {
    js: "/* Includes wasm_exec.js: Copyright 2018 The Go Authors, BSD-style license, https://go.dev/LICENSE */",
  },
});
