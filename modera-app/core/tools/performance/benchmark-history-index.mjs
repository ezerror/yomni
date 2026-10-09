import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
const revision = process.argv[2];
if (!revision) throw Error("Provide the baseline Git revision");
const root = await mkdtemp(resolve("artifacts/history-performance-"));
const file =
  "modera-app/core/apps/desktop/src/main/infrastructure/history-index-repository.ts";
const source = execFileSync("git", ["show", `${revision}:${file}`], {
  encoding: "utf8",
});
const baseline = join(root, "baseline.mjs"),
  current = join(root, "current.mjs");
await build({
  stdin: {
    contents: source,
    loader: "ts",
    resolveDir: resolve("core/apps/desktop/src/main/infrastructure"),
  },
  outfile: baseline,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
await build({
  entryPoints: [
    resolve(
      "core/apps/desktop/src/main/infrastructure/history-index-repository.ts",
    ),
  ],
  outfile: current,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const results = {};
for (const [name, path] of Object.entries({ baseline, current })) {
  const { HistoryIndexRepository } = await import(pathToFileURL(path));
  const index = new HistoryIndexRepository(join(root, `${name}.sqlite`));
  const history = {
    id: "11111111-1111-4111-8111-111111111111",
    projectId: "default",
    title: "Benchmark",
    createdAt: "now",
    updatedAt: "now",
    messages: Array.from({ length: 500 }, (_, i) => ({
      id: `m-${i}`,
      role: "assistant",
      content: `Historical answer ${i} `.repeat(12),
      createdAt: "now",
    })),
  };
  try {
    index.update(history);
    const times = [];
    for (let i = 0; i < 8; i++) {
      const start = performance.now();
      index.update({
        ...history,
        updatedAt: `time-${i}`,
        messages: [
          ...history.messages,
          {
            id: "new",
            role: "user",
            content: `Appended ${i}`,
            createdAt: "now",
          },
        ],
      });
      times.push(performance.now() - start);
    }
    results[name] = {
      medianMs: [...times].sort((a, b) => a - b)[4],
      samplesMs: times,
    };
  } finally {
    index.close();
  }
}
const output = {
  baselineRevision: revision,
  historyMessages: 500,
  ...results,
  speedup: results.baseline.medianMs / results.current.medianMs,
};
await writeFile(join(root, "results.json"), JSON.stringify(output, null, 2));
console.log(JSON.stringify(output));
