import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceCommit } from "./orca-functional-cases.mjs";

export async function runOrcaVitest({ pluginName, cases, files, pattern }) {
  const [output] = process.argv.slice(2);
  assert.ok(output, `Usage: node ${basename(process.argv[1])} <results.json>`);
  const outputPath = resolve(output);
  const evidence = `${outputPath}.vitest.json`;
  const plugin = fileURLToPath(
    new URL(`../../../../plugins/${pluginName}/`, import.meta.url),
  );
  const require = createRequire(join(plugin, "package.json"));
  const vitest = join(
    dirname(require.resolve("vitest/package.json")),
    "vitest.mjs",
  );
  await writeFile(evidence, "");
  const child = spawnSync(
    process.execPath,
    [
      vitest,
      "run",
      ...files,
      "--testNamePattern",
      pattern,
      "--reporter=json",
      "--outputFile",
      evidence,
    ],
    { cwd: plugin, stdio: "inherit" },
  );
  if (child.error) throw child.error;
  assert.equal(child.signal, null, "Vitest was interrupted");
  const reporter = JSON.parse(await readFile(evidence, "utf8"));
  const executed = new Map(
    reporter.testResults.flatMap(({ assertionResults }) =>
      assertionResults.map((result) => [result.title, result]),
    ),
  );
  const results = [...cases.values()].flat().map(({ id, testName }) => {
    const result = executed.get(testName);
    assert.ok(result, `Missing result: ${testName}`);
    assert.ok(
      ["passed", "failed"].includes(result.status),
      `Test did not run: ${testName}`,
    );
    console.log(`${result.status.toUpperCase()} ${id}`);
    return {
      id,
      status: result.status,
      ...(result.failureMessages?.length
        ? { error: result.failureMessages.join("\n") }
        : {}),
    };
  });
  await writeFile(
    outputPath,
    JSON.stringify({ source: sourceCommit, results }, null, 2) + "\n",
  );
  if (child.status || results.some(({ status }) => status === "failed"))
    process.exitCode = 1;
}
