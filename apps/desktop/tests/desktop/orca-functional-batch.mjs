import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  codexTransportCases,
  terminalEscapeCases,
  terminalLinkCases,
  terminalStreamCases,
} from "./orca-batch-cases.mjs";
import {
  codexPatchCardCasesBySource,
  codexPatchPersistenceCasesBySource,
  fileGitStatusCasesBySource,
  gitReviewCasesBySource,
  sourceCommit,
  terminalInputCasesBySource,
  worktreeCasesBySource,
} from "./orca-functional-cases.mjs";
import { runOrcaNodeTests } from "./orca-node-test-results.mjs";
import { runOrcaVitest } from "./orca-vitest-results.mjs";

const [inventory, output, ...priorEvidence] = process.argv.slice(2);
assert.ok(
  inventory && output,
  "Usage: node orca-functional-batch.mjs <ORCA inventory.json> <output-dir> [prior results.json ...]",
);
const directory = resolve(output);
await mkdir(directory, { recursive: true });
const outputFile = (owner) => join(directory, `${owner}-results.json`);
const nodeSuites = [
  [
    "worktrees",
    worktreeCasesBySource,
    "plugins/worktrees/tests/worktrees.test.ts",
    ["--import", "tsx"],
  ],
  [
    "file-git-status",
    fileGitStatusCasesBySource,
    "plugins/file-manager/tests/commands.test.mjs",
  ],
];
const vitestSuites = [
  [
    "git",
    gitReviewCasesBySource,
    ["tests/git-change-list.test.ts", "tests/run-changes.test.ts"],
  ],
  ["model-cli", codexTransportCases, ["tests/cli-transport.test.ts"]],
  [
    "terminal",
    new Map([
      ...terminalInputCasesBySource,
      ...terminalLinkCases,
      ...terminalEscapeCases,
      ...terminalStreamCases,
    ]),
    [
      "tests/terminal-paste.test.ts",
      "tests/terminal-links.parity.ts",
      "tests/terminal-partial-escape-tail.test.ts",
      "tests/terminal-stream-position.test.ts",
    ],
    "vitest.orca.config.ts",
  ],
  [
    "conversation-views",
    codexPatchCardCasesBySource,
    ["tests/orca-codex-file-change.test.tsx"],
  ],
  [
    "runs",
    codexPatchPersistenceCasesBySource,
    ["tests/orca-codex-patch-persistence.test.ts"],
  ],
];

const evidence = [];
for (const [owner, cases, file, args] of nodeSuites) {
  const target = outputFile(owner);
  await runOrcaNodeTests(
    cases,
    new URL(`../../../../${file}`, import.meta.url),
    args,
    target,
  );
  evidence.push(target);
}
for (const [pluginName, cases, files, config] of vitestSuites) {
  const target = outputFile(pluginName);
  const names = [...cases.values()]
    .flat()
    .map(({ testName }) => testName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  await runOrcaVitest({
    pluginName,
    cases,
    files,
    config,
    output: target,
    pattern: `(?:${names.join("|")})$`,
  });
  evidence.push(target);
}
const report = join(directory, "functional-report.json");
execFileSync(
  process.execPath,
  [
    fileURLToPath(new URL("./orca-functional-report.mjs", import.meta.url)),
    inventory,
    report,
    ...priorEvidence,
    ...evidence,
  ],
  { stdio: "inherit" },
);
await writeFile(
  join(directory, "batch-run.json"),
  JSON.stringify({ source: sourceCommit, report, evidence }, null, 2) + "\n",
);
