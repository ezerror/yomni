import type { AgentLaunchCatalogItem } from "@yomni/contracts/model-cli";

// These Claude options consume a first value even if it looks like "--".
// Optional flags and --name=value consume no additional token.
const claudeValues = new Set([
  "--add-dir", "--agent", "--agents", "--allowedTools", "--allowed-tools",
  "--append-system-prompt", "--append-system-prompt-file", "--autocompact",
  "--betas", "--debug-file", "--disallowedTools", "--disallowed-tools",
  "--effort", "--environment", "--fallback-model", "--file", "--input-format",
  "--json-schema", "--max-budget-usd", "--mcp-config", "--model", "-n", "--name",
  "--output-format", "--permission-mode", "--permission-prompts", "--permission-prompt-tool",
  "--plugin-dir", "--plugin-url", "--remote-control-session-name-prefix", "--session-id",
  "--setting-sources", "--settings", "--system-prompt", "--system-prompt-file",
  "--system-prompt-snapshot", "--tools",
]);

function programName(path: string | undefined) {
  return path?.split(/[\\/]/).pop()?.toLowerCase().replace(/\.(?:exe|cmd|ps1|bat|[cm]?js)$/, "");
}

function unavailable(): never {
  throw new Error("Use an initial prompt only with a new, supported terminal command.");
}

/** Work on the configured agent argv, before resolving any npm shim to Node. */
export function terminalInitialPrompt(agent: AgentLaunchCatalogItem, executable: string, text: string) {
  const args = agent.terminalLaunchArgs ?? agent.args;
  const claude = agent.id === "claude";
  const program = programName(agent.executable);
  const happy = claude && program === "happy";
  let start = 0;
  if (program === "mise" && (args[0] === "exec" || args[0] === "x")) {
    const boundary = args.indexOf("--");
    if (boundary === -1 || programName(args[boundary + 1]) !== agent.id) unavailable();
    start = boundary + 2;
  } else if (program !== agent.id && !happy) {
    unavailable();
  }
  // Happy adds its own options after the supplied args. An inserted "--"
  // would make those options part of the prompt instead.
  let separate = !happy;
  for (let i = start; i < args.length; i++) {
    const token = args[i]!;
    if (token === "--") {
      separate = false;
      break;
    }
    if (/^(?:--resume|--continue|--fork-session|-r|-c)(?:=|$)/.test(token)) unavailable();
    if (claude && claudeValues.has(token) && ++i >= args.length) unavailable();
  }
  if (happy && text.startsWith("-")) unavailable();
  return { executable, args, suffix: separate ? ["--", text] : [text] };
}
