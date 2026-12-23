import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const outDir = resolve(root, "lib");
mkdirSync(outDir, { recursive: true });

const buildResult = await Bun.build({
  entrypoints: [resolve(root, "src/index.ts")],
  outdir: outDir,
  target: "bun",
  format: "esm",
  sourcemap: "linked",
  minify: false,
});

if (!buildResult.success) {
  for (const log of buildResult.logs) {
    console.error(log);
  }
  process.exit(1);
}

console.log("Built dsh-swarm-plugin -> lib/index.js");

const clientSrc = resolve(root, "src/client/client.js");
if (existsSync(clientSrc)) {
  const clientOut = resolve(outDir, "client.js");
  copyFileSync(clientSrc, clientOut);
  console.log("Copied web client bundle: src/client/client.js -> lib/client.js");
} else {
  console.log("Skipped web client bundle copy: src/client/client.js not found");
}
