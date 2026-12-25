import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolve_quickjs_wasm_path } from "@herbin/dsh-swarm-repl";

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
chmodSync(bundlePath, 0o644);
console.log("Built dsh-swarm-plugin -> lib/index.js");

const ptcRegistryPath = resolve(outDir, "ptc-registry.js");
const ptcRegistryResult = await Bun.build({
  entrypoints: [resolve(root, "src/ptc-registry.ts")],
  outdir: outDir,
  target: "bun",
  format: "esm",
  sourcemap: "none",
  minify: false,
  external: ["@deepseek-ai/*"],
});

if (!ptcRegistryResult.success) {
  for (const log of ptcRegistryResult.logs) {
    console.error(log);
  }
  process.exit(1);
}

writeFileSync(ptcRegistryPath, sanitize_module_comments(readFileSync(ptcRegistryPath, "utf8")));
chmodSync(ptcRegistryPath, 0o644);
console.log("Built dsh-swarm-plugin/ptc-registry -> lib/ptc-registry.js");

const clientSrc = resolve(root, "src/client/client.js");
if (existsSync(clientSrc)) {
  const clientOut = resolve(outDir, "client.js");
  copyFileSync(clientSrc, clientOut);
  chmodSync(clientOut, 0o644);
  console.log("Copied web client bundle: src/client/client.js -> lib/client.js");
} else {
  console.log("Skipped web client bundle copy: src/client/client.js not found");
}

const quickjsWasmPath = resolve_quickjs_wasm_path();
const quickjsWasmOut = resolve(outDir, "quickjs.wasm");
copyFileSync(quickjsWasmPath, quickjsWasmOut);
chmodSync(quickjsWasmOut, 0o644);
console.log("Copied QuickJS WASI runtime -> lib/quickjs.wasm");
