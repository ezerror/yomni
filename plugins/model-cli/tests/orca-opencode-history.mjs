import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startVitest } from "vitest/node";

// The reference API paginates, while Yomni indexes the conversation as a whole.
// Read the same ephemeral DB before Orca tears it down. Its own assertions still
// exercise Orca. Only compare the common text and directory projections here.
export async function compareOpenCodeHistory(root, temp) {
  const base = "src/main/native-chat/transcript-history/opencode/transcript-opencode-sqlite-query";
  const test = base + ".test.ts";
  const report = join(temp, "history.json");
  const proof = join(temp, "history.jsonl");
  const canonical = path => path.replaceAll("\\", "/");
  const bridge = canonical(fileURLToPath(new URL("./orca-opencode-reader.mjs", import.meta.url)));
  const plugin = {
    name: "compare-history-inputs", enforce: "pre",
    resolveId(id, importer) {
      if (!importer) return;
      if (canonical(importer) === root + "/" + test && id === "./transcript-opencode-sqlite-query") return bridge;
      if (canonical(importer) === bridge && id === "orca:history") return root + "/" + base + ".ts";
      if (id === "zod" && canonical(importer).startsWith(root + "/"))
        return fileURLToPath(import.meta.resolve("zod/v4"));
    },
  };
  const run = await startVitest("test", [test], {
    root, config:false, run:true, watch:false, cache:false, reporters:["default","json"],
    outputFile:{json:report},
  }, {
    plugins:[plugin], esbuild:{tsconfigRaw:"{}"}, cacheDir:join(temp,"history"),
    define:{ __YOMNI_HISTORY_PROOF__:JSON.stringify(proof) },
    resolve:{alias:[{find:/^vitest$/,replacement:fileURLToPath(import.meta.resolve("vitest"))}]},
  });
  await run.close();
  const result = JSON.parse(await readFile(report, "utf8"));
  assert.equal(result.success, true);
  assert.equal(result.numPassedTests, 5);
  assert.equal(result.numTotalTests, 5);
  const traces = (await readFile(proof, "utf8")).trim().split("\n").sort();
  assert.deepEqual(traces, ["cwd","text-1","text-3","text-3","text-4"]);
  return traces;
}
