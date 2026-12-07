import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const desktop = fileURLToPath(new URL("../../", import.meta.url));
const fixtures = fileURLToPath(
  new URL("./orca-source-suites/", import.meta.url),
);
const sourceSuites = [
  {
    key: "git-metadata-path",
    source: "src/shared/git/metadata/git-metadata-path.test.ts",
    imports: { "./git-metadata-path": "plugins/worktrees/src/git-paths.ts" },
  },
  {
    key: "cross-platform-path",
    source: "src/shared/file-access/cross-platform-path.test.ts",
    imports: {
      "./cross-platform-path":
        "apps/desktop/tests/desktop/orca-source-suites/worktree-path-adapter.ts",
    },
  },
  {
    key: "acp-json-rpc-peer",
    source: "src/main/acp/transport/acp-json-rpc-peer.test.ts",
    imports: {
      "./acp-json-rpc-peer":
        "plugins/model-cli/src/transport/acp/acp-json-rpc-peer.ts",
      "./acp-peer-limits":
        "plugins/model-cli/src/transport/acp/acp-peer-limits.ts",
      "./acp-errors": "plugins/model-cli/src/transport/acp/acp-errors.ts",
      "../process/testing/acp-scripted-agent.test-support":
        "apps/desktop/tests/desktop/orca-source-suites/acp-scripted-agent.test-support.ts",
      "../../native-chat/agent-session-wire/__fixtures__/startup-protocol-rejections.json":
        "apps/desktop/tests/desktop/orca-source-suites/acp-startup-protocol-rejection.json",
    },
  },
  {
    key: "ndjson",
    source: "src/main/daemon/transport/framing/testing/ndjson.test.ts",
    imports: {
      "../../../../../shared/json-stream/main-process-ndjson-framer":
        "plugins/model-cli/src/transport/acp/main-process-ndjson-framer.ts",
    },
  },
];

export async function readOrcaInventory(path) {
  const contents = await readFile(path, "utf8");
  if (!path.endsWith(".jsonl")) return JSON.parse(contents);
  const [summary, ...index] = contents
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  return { summary, index };
}

function suiteDefinitions(inventory, suite) {
  const file = inventory.index.find(({ file }) => file === suite.source);
  assert.ok(file && !file.performance && file.cases.length, suite.source);
  return file.cases;
}

const variantId = (key, line) => `source-suite-${key}-${line}`;

export function mirroredCasesBySource(inventory) {
  return sourceSuites.flatMap((suite) =>
    suiteDefinitions(inventory, suite).map(({ line }) => [
      `${suite.source}:${line}`,
      [{ id: variantId(suite.key, line), migrated: true }],
    ]),
  );
}

function rewriteSuite(text, suite, cases) {
  const file = ts.createSourceFile(
    suite.source,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const definitions = new Map(cases.map((entry) => [entry.line, entry]));
  const instrumented = new Set();
  const edits = [];
  const replace = (node, replacement) =>
    edits.push({ start: node.getStart(file), end: node.end, replacement });
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const specifier = node.moduleSpecifier.text;
      const binding = suite.imports[specifier];
      if (binding) {
        replace(
          node.moduleSpecifier,
          JSON.stringify(resolve(repo, binding).replaceAll("\\", "/")),
        );
      } else if (node.importClause?.isTypeOnly) {
        replace(node, "");
      } else {
        assert.ok(
          specifier === "vitest" || specifier.startsWith("node:"),
          `Unbound ORCA import: ${suite.source} ${specifier}`,
        );
      }
    }
    if (ts.isCallExpression(node)) {
      const line =
        file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      const definition = definitions.get(line);
      const title = node.arguments[0];
      if (
        definition &&
        title &&
        ts.isStringLiteralLike(title) &&
        title.text === definition.name &&
        node.arguments.length >= 2
      ) {
        assert.ok(
          !instrumented.has(line),
          `Ambiguous ORCA case ${suite.source}:${line}`,
        );
        instrumented.add(line);
        replace(
          title,
          JSON.stringify(`[${variantId(suite.key, line)}] ${title.text}`),
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.deepEqual(
    instrumented,
    new Set(definitions.keys()),
    `The copied suite does not match ${suite.source}`,
  );
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);
  }
  return text;
}

export async function runMirroredSuites(inventory, output) {
  const artifactRoot = resolve(desktop, "artifacts");
  await mkdir(artifactRoot, { recursive: true });
  const staging = await mkdtemp(join(artifactRoot, "orca-mirrored-run-"));
  await Promise.all(
    sourceSuites.map(async (suite) => {
      const text = await readFile(
        join(fixtures, `${suite.key}.ts.txt`),
        "utf8",
      );
      await writeFile(
        join(staging, `${suite.key}.test.ts`),
        rewriteSuite(text, suite, suiteDefinitions(inventory, suite)),
      );
    }),
  );
  const config = join(staging, "vitest.config.mjs");
  await writeFile(
    config,
    `export default { test: { include: [${JSON.stringify(staging.replaceAll("\\", "/") + "/*.test.ts")}], maxWorkers: 4 } };\n`,
  );
  const assertions = join(dirname(output), "mirrored-vitest.json");
  const args = [
    resolve(repo, "node_modules/vitest/vitest.mjs"),
    "run",
    "--config",
    config,
    "--reporter=json",
    "--outputFile",
    assertions,
  ];
  const exitCode = await new Promise((resolveExit, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: desktop,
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
  const report = JSON.parse(await readFile(assertions, "utf8"));
  const observations = Map.groupBy(
    report.testResults.flatMap(({ assertionResults }) => assertionResults),
    ({ title }) => /^\[([^\]]+)\]/.exec(title)?.[1],
  );
  const results = mirroredCasesBySource(inventory).map(([, [variant]]) => {
    const runs = observations.get(variant.id) ?? [];
    observations.delete(variant.id);
    const failures = runs.filter(({ status }) => status === "failed");
    const count = runs.filter(({ status }) => status === "passed").length;
    const status = failures.length
      ? "failed"
      : count === 0
        ? "blocked"
        : count === runs.length
          ? "passed"
          : "partial";
    return {
      id: variant.id,
      status,
      checks: runs.map(({ title, status }) => ({ title, status })),
      ...(failures.length
        ? {
            error: failures
              .flatMap(({ failureMessages }) => failureMessages)
              .join("\n"),
          }
        : {}),
      ...(runs.length === 0
        ? { missing: "Vitest did not collect this source test." }
        : {}),
    };
  });
  assert.equal(
    observations.size,
    0,
    "Unexpected tests collected in a mirrored suite.",
  );
  await writeFile(
    output,
    JSON.stringify({ source: inventory.summary.source, results }, null, 2) +
      "\n",
  );
  if (exitCode) process.exitCode = 1;
}
