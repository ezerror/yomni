import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { readManifest, verifyResults, pluginRoot } from "./manifest.mjs";
const require = createRequire(import.meta.url);
readManifest();
const resultFile = resolve(pluginRoot, "artifacts/octop-parity/results.json");
mkdirSync(dirname(resultFile), { recursive: true });
const vitest = resolve(
  dirname(require.resolve("vitest/package.json")),
  "vitest.mjs",
);
const run = spawnSync(
  process.execPath,
  [
    vitest,
    "run",
    "tests",
    "--reporter=default",
    "--reporter=json",
    `--outputFile=${resultFile}`,
  ],
  { cwd: pluginRoot, stdio: "inherit", windowsHide: true },
);
if (run.status !== 0) process.exit(run.status ?? 1);
const summary = verifyResults(JSON.parse(readFileSync(resultFile, "utf8")));
writeFileSync(
  resolve(dirname(resultFile), "summary.json"),
  JSON.stringify(summary, null, 2) + "\n",
);
console.log("Octop source-test parity verified:", JSON.stringify(summary));
