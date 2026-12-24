import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const outDir = resolve(root, "lib");
mkdirSync(outDir, { recursive: true });

const bundlePath = resolve(outDir, "index.js");
const mapPath = resolve(outDir, "index.js.map");

const buildResult = await Bun.build({
  entrypoints: [resolve(root, "src/index.ts")],
  outdir: outDir,
  target: "bun",
  format: "esm",
  sourcemap: "none",
  minify: false,
});

if (!buildResult.success) {
  for (const log of buildResult.logs) {
    console.error(log);
  }
  process.exit(1);
}

if (existsSync(mapPath)) rmSync(mapPath, { force: true });

function sanitize_module_comments(source: string): string {
  return source.replace(/^([ \t]*\/\/[ \t]+)(\S.*)$/gm, (line, lead: string, body: string) => {
    const trimmed = body.trim();
    if (!/\.(?:[cm]?js|jsx|ts|tsx|json|wasm)$/.test(trimmed)) return line;
    const nodeModulesIndex = trimmed.lastIndexOf("node_modules/");
    if (nodeModulesIndex >= 0) return `${lead}${trimmed.slice(nodeModulesIndex)}`;
    if (trimmed.startsWith("/") || /^[A-Za-z]:[\\/]/.test(trimmed)) return `${lead}<external-module>`;
    return line;
  });
}

writeFileSync(bundlePath, sanitize_module_comments(readFileSync(bundlePath, "utf8")));

console.log("Built dsh-swarm-plugin -> lib/index.js");

const clientSrc = resolve(root, "src/client/client.js");
if (existsSync(clientSrc)) {
  const clientOut = resolve(outDir, "client.js");
  copyFileSync(clientSrc, clientOut);
  console.log("Copied web client bundle: src/client/client.js -> lib/client.js");
} else {
  console.log("Skipped web client bundle copy: src/client/client.js not found");
}
