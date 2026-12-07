import { fileGitStatusCasesBySource } from "./orca-functional-cases.mjs";
import { runOrcaNodeTests } from "./orca-node-test-results.mjs";

await runOrcaNodeTests(
  fileGitStatusCasesBySource,
  new URL(
    "../../../../plugins/file-manager/tests/commands.test.mjs",
    import.meta.url,
  ),
);
