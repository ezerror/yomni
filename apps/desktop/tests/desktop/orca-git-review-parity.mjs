import { gitReviewCasesBySource } from "./orca-functional-cases.mjs";
import { runOrcaVitest } from "./orca-vitest-results.mjs";

await runOrcaVitest({
  pluginName: "git",
  cases: gitReviewCasesBySource,
  files: ["tests/git-change-list.test.ts", "tests/run-changes.test.ts"],
  pattern: "^ORCA Git change list",
});
