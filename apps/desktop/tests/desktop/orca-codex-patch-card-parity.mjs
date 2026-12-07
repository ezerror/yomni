import { codexPatchCardCasesBySource } from "./orca-functional-cases.mjs";
import { runOrcaVitest } from "./orca-vitest-results.mjs";

await runOrcaVitest({
  pluginName: "conversation-views",
  cases: codexPatchCardCasesBySource,
  files: ["tests/orca-codex-file-change.test.tsx"],
  pattern: "^ORCA Codex patch",
});
