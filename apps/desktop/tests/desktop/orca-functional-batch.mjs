import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  codexTransportCases,
  gitProcessBytesCases,
  gitRemoteErrorCases,
  savedCloneCases,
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

const { positionals, values } = parseArgs({
  options: {
    output: { type: "string" },
    evidence: { type: "string", multiple: true },
  },
  allowPositionals: true,
});
const [inventoryPath, outputPath, ...legacyEvidence] = positionals;
assert.ok(
  !outputPath || !values.output,
  "Specify the batch output directory once.",
);
const inventory =
  inventoryPath ??
  fileURLToPath(new URL("./orca-source-inventory.jsonl", import.meta.url));
const priorEvidence = [...legacyEvidence, ...(values.evidence ?? [])];
let directory = values.output ?? outputPath;
if (directory) {
  directory = resolve(directory);
  await mkdir(directory, { recursive: true });
} else {
  const artifacts = fileURLToPath(
    new URL("../../artifacts/desktop/", import.meta.url),
  );
  await mkdir(artifacts, { recursive: true });
  directory = await mkdtemp(join(artifacts, "orca-functional-batch-"));
}
console.log("ORCA batch results:", directory);
const outputFile = (owner) => join(directory, `${owner}-results.json`);
const nodeSuites = [
  [
    "git-process-bytes",
    gitProcessBytesCases,
    "plugins/project-actions/tests/orca-git-process-bytes.test.ts",
    ["--import", "tsx"],
  ],
  [
    "project-git-remotes",
    gitRemoteErrorCases,
    "plugins/project-actions/tests/orca-git-remote-error.test.ts",
    ["--import", "tsx"],
  ],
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
  ["projects", savedCloneCases, ["tests/orca-saved-clone-target.test.ts"]],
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
