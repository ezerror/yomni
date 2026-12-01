import { join } from "node:path";
import type { AgentConnection } from "@yomni/contracts";

export function codexAccountHome(
  root: string,
  connection: Pick<AgentConnection, "authentication" | "id">,
): string | undefined {
  return connection.authentication === "isolated-cli"
    ? join(root, "cli-homes", connection.id)
    : undefined;
}

const parentSessionKeys = new Set([
  "CODEX_THREAD_ID",
  "CODEX_SESSION_ID",
  "CODEX_TOOL_CALL_ID",
  "CODEX_VERSION",
  "CODEX_CI",
  "CODEX_PERMISSION_PROFILE",
  "CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS",
  "CODEX_PLUGIN_METRICS_OUTPUT",
  "CODEX_WINDOWS_REGISTERED_CORE",
]);
const parentAccountKeys = new Set([
  "CODEX_HOME",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "CODEX_ACCESS_TOKEN",
]);

/** An independently launched Codex keeps the account and configuration, but starts its own session. */
export function inheritedCodexSessionKeys(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): string[] {
  return Object.keys(env).filter((key) =>
    parentSessionKeys.has(platform === "win32" ? key.toUpperCase() : key),
  );
}

export function inheritedCodexAccountKeys(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): string[] {
  return Object.keys(env).filter((key) =>
    parentAccountKeys.has(platform === "win32" ? key.toUpperCase() : key),
  );
}
