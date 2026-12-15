import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startVitest } from "vitest/node";

// These suites keep their reference implementations. The bridge additionally
// runs the plugin on each live input, checking only fields common to both APIs.
const comparisons = {
  openCodeHistory: {
    base:"src/main/native-chat/transcript-history/opencode/transcript-opencode-sqlite-query",
    adapter:"./orca-opencode-reader.mjs", count:5, expected:["cwd","text-1","text-3","text-3","text-4"],
  },
  agyFailures: {
    base:"src/main/acp/acp-dialects/antigravity-executor-error",
    adapter:"./orca-agy-errors.mjs", count:8, via:["src/main/acp/acp-dialects/antigravity-dialect.ts"],
    expected:["400","400","400","401","403","500",...Array(7).fill("other")],
  },
};

async function compare(root, temp, name, spec, orcaRequire) {
  const test = spec.base + ".test.ts";
  const sources = [test,...spec.via ?? []].map(file => root + "/" + file);
  const report = join(temp, name + ".json");
  const proof = join(temp, name + ".jsonl");
  const canonical = path => path.replaceAll("\\", "/");
  const bridge = canonical(fileURLToPath(new URL(spec.adapter, import.meta.url)));
  const plugin = {
    name: "compare-" + name, enforce: "pre",
    resolveId(id, importer) {
      if (!importer) return;
      if (sources.includes(canonical(importer)) && id === "./" + spec.base.split("/").at(-1)) return bridge;
      if (canonical(importer) === bridge && id === "orca:original") return root + "/" + spec.base + ".ts";
      if (["smol-toml","diff","zod"].includes(id) && canonical(importer).startsWith(root + "/"))
        return orcaRequire.resolve(id);
    },
  };
  const run = await startVitest("test", [test], {
    root, config:false, run:true, watch:false, cache:false, reporters:["default","json"],
    outputFile:{json:report},
  }, {
    plugins:[plugin], esbuild:{tsconfigRaw:"{}"}, cacheDir:join(temp,name),
    define:{ __YOMNI_INPUT_PROOF__:JSON.stringify(proof) },
    resolve:{alias:[{find:/^vitest$/,replacement:fileURLToPath(import.meta.resolve("vitest"))}]},
  });
  await run.close();
  const result = JSON.parse(await readFile(report, "utf8"));
  assert.equal(result.success, true);
  assert.equal(result.numPassedTests, spec.count);
  assert.equal(result.numTotalTests, spec.count);
  const traces = (await readFile(proof, "utf8")).trim().split("\n").sort();
  assert.deepEqual(traces, spec.expected);
  return traces;
}

export async function compareSharedInputs(root, temp, orcaRequire) {
  const results = {};
  for (const [name,spec] of Object.entries(comparisons))
    results[name] = await compare(root, temp, name, spec, orcaRequire);
  return results;
}
