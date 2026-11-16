import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

export const directory = dirname(fileURLToPath(import.meta.url));
export const pluginRoot = resolve(directory, "../..");
export function readManifest() {
  const inventory = JSON.parse(
    readFileSync(resolve(directory, "source-inventory.json"), "utf8"),
  );
  const expected = new Set(
    inventory.files.flatMap((file) =>
      file.tests.map((test) => `${file.path}::${test.name}`),
    ),
  );
  const rows = readdirSync(directory)
    .filter((name) => name.endsWith("-mapping.json"))
    .flatMap((name) =>
      JSON.parse(readFileSync(resolve(directory, name), "utf8")),
    );
  const seen = new Set(),
    errors = [];
  for (const row of rows) {
    const id = `${row.sourceFile}::${row.sourceTest}`;
    if (!expected.has(id)) errors.push(`Unknown reference ${id}`);
    if (seen.has(id)) errors.push(`Duplicate reference ${id}`);
    seen.add(id);
    if (!["covered", "adapted", "not-applicable"].includes(row.status))
      errors.push(`Invalid status ${id}`);
    if (typeof row.reason !== "string" || row.reason.trim().length < 16)
      errors.push(`Missing rationale ${id}`);
    if (row.status !== "not-applicable" && !row.yomniTests?.length)
      errors.push(`Missing executable mapping ${id}`);
    for (const test of row.yomniTests ?? []) {
      const file = resolve(pluginRoot, test.file),
        path = relative(pluginRoot, file);
      if (
        path.startsWith("..") ||
        isAbsolute(path) ||
        !existsSync(file) ||
        !test.file.endsWith(".test.ts")
      )
        errors.push(`Invalid Yomni test path ${id}`);
      try {
        if (test.titlePattern.length < 12) throw new Error();
        new RegExp(test.titlePattern);
      } catch {
        errors.push(`Invalid title pattern ${id}`);
      }
    }
  }
  for (const id of expected)
    if (!seen.has(id)) errors.push(`Unmapped reference ${id}`);
  if (errors.length) throw new Error(errors.join("\n"));
  return {
    inventory,
    rows,
    summary: {
      sourceFunctions: expected.size,
      ...Object.fromEntries(
        ["covered", "adapted", "not-applicable"].map((status) => [
          status,
          rows.filter((row) => row.status === status).length,
        ]),
      ),
    },
  };
}
export function verifyResults(report) {
  const manifest = readManifest(),
    errors = [];
  for (const row of manifest.rows) {
    if (row.status === "not-applicable") continue;
    for (const target of row.yomniTests) {
      const file = resolve(pluginRoot, target.file).replaceAll("\\", "/");
      const suite = report.testResults.find(
        (suite) => resolve(suite.name).replaceAll("\\", "/") === file,
      );
      const matches =
        suite?.assertionResults.filter((test) =>
          new RegExp(target.titlePattern).test(test.fullName),
        ) ?? [];
      if (!matches.length || matches.some((test) => test.status !== "passed"))
        errors.push(
          `${row.sourceFile}::${row.sourceTest} -> ${target.file} / ${target.titlePattern}`,
        );
    }
  }
  if (errors.length)
    throw new Error(
      `Missing or failed executed parity evidence:\n${errors.join("\n")}`,
    );
  if (report.numFailedTests || report.numFailedTestSuites)
    throw new Error("Yomni tests failed");
  return { ...manifest.summary, yomniTests: report.numPassedTests };
}
