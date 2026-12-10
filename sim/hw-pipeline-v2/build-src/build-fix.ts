// Rebuilds the FIXTOOLS bundle and swaps it into every fix Function file (keeping each file's call code).
// Run from the repo root: node sim/hw-pipeline-v2/build-src/build-fix.ts
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";

const DIR = "sim/hw-pipeline-v2/functions/";
const FILES = ["fix-prepare", "prep-1", "prep-2", "prep-3", "try-1", "try-2", "try-3", "line-result", "fix-finalize"];
const START = '"use strict";var FIXTOOLS=';

const out = await build({
  entryPoints: ["sim/hw-pipeline-v2/build-src/fixentry.ts"],
  bundle: true, format: "iife", globalName: "FIXTOOLS", platform: "neutral", target: "es2022", minify: true, legalComments: "none", write: false,
});
const bundle = out.outputFiles[0].text.trimEnd() + "\n";
for (const f of FILES) {
  const path = `${DIR}${f}.js`;
  const text = await readFile(path, "utf8");
  if (!text.startsWith(START)) throw new Error(`${path}: does not start with the FIXTOOLS bundle`);
  // The old bundle ends at the last "})();\n" before the first line that uses FIXTOOLS or $ref.
  const firstCall = text.search(/\n(?:return|const|let)\b[^\n]*(?:FIXTOOLS\.|\$ref\.)/);
  const cut = text.lastIndexOf("})();\n", firstCall + 1) + "})();\n".length;
  if (firstCall < 0 || cut < START.length) throw new Error(`${path}: can't find where the call code starts`);
  await writeFile(path, bundle + text.slice(cut));
}
console.log(`FIXTOOLS ${(bundle.length / 1024).toFixed(1)} KiB -> ${FILES.length} files`);
