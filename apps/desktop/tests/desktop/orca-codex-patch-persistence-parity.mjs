import { codexPatchPersistenceCasesBySource } from "./orca-functional-cases.mjs";
import { runOrcaVitest } from "./orca-vitest-results.mjs";

await runOrcaVitest({
  pluginName: "runs",
  cases: codexPatchPersistenceCasesBySource,
  files: ["tests/orca-codex-patch-persistence.test.ts"],
  pattern: "^ORCA Codex patch",
});
