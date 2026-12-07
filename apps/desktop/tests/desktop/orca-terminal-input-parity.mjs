import { terminalInputCasesBySource } from "./orca-functional-cases.mjs";
import { runOrcaVitest } from "./orca-vitest-results.mjs";

await runOrcaVitest({
  pluginName: "terminal",
  cases: terminalInputCasesBySource,
  files: ["tests/terminal-paste.test.ts"],
  pattern: "^ORCA terminal paste",
});
