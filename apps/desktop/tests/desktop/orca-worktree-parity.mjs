import { worktreeCasesBySource } from "./orca-functional-cases.mjs";
import { runOrcaNodeTests } from "./orca-node-test-results.mjs";

await runOrcaNodeTests(
  worktreeCasesBySource,
  new URL(
    "../../../../plugins/worktrees/tests/worktrees.test.ts",
    import.meta.url,
  ),
  ["--import", "tsx"],
);
