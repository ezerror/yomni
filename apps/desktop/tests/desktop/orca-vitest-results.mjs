import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceCommit } from "./orca-functional-cases.mjs";

export async function runOrcaVitest({
  pluginName,
  cases,
  files,
  pattern,
  config,
  output = process.argv[2],
}) {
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
  const args = [
    vitest,
    "run",
    ...files,
    ...(config ? ["--config", config] : []),
    "--testNamePattern",
    pattern,
    "--reporter=json",
    "--outputFile",
    evidence,
  ];
  const exitCode = await new Promise((resolveExit, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: plugin,
      windowsHide: true,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("close", (code, signal) =>
      signal
        ? reject(new Error(`Vitest terminated with ${signal}`))
        : resolveExit(code),
    );
  });
  const reporter = JSON.parse(await readFile(evidence, "utf8"));
  const executed = reporter.testResults.flatMap(({ name, assertionResults }) =>
    assertionResults.map((result) => ({ file: resolve(name), ...result })),
  );
  const results = [...cases.values()]
    .flat()
    .map(({ id, testName, testFile, missing }) => {
      const matching = executed.filter(
        ({ title, file }) =>
          title === testName &&
          (!testFile || file === resolve(plugin, testFile)),
      );
      assert.equal(
        matching.length,
        1,
        `Expected one run for ${id}: ${testName}`,
      );
      const [result] = matching;
      assert.ok(
        ["passed", "failed"].includes(result.status),
        `Test did not run: ${testName}`,
      );
      const status =
        result.status === "passed" && missing ? "partial" : result.status;
      console.log(`${status.toUpperCase()} ${id}`);
      return {
        id,
        status,
        ...(missing ? { missing } : {}),
        ...(result.failureMessages?.length
          ? { error: result.failureMessages.join("\n") }
          : {}),
      };
    });
  await writeFile(
    outputPath,
    JSON.stringify({ source: sourceCommit, results }, null, 2) + "\n",
  );
  if (exitCode || results.some(({ status }) => status === "failed"))
    process.exitCode = 1;
  return results;
}
