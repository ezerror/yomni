import { terminalHandoffError, type AgentConnection, type ModelSelection } from "@yomni/contracts";

export function codexTerminalModelOptions(
  connection: AgentConnection,
  selection: ModelSelection,
) {
  const model = selection.model;
  if (!connection.models.includes(model) || /^\s*-|[\0\r\n]/.test(model))
    throw terminalHandoffError("TERMINAL_MODEL", "Select a model enabled on this Codex connection");

  const metadata = connection.inspection?.models.find(({ id }) => id === model);
  const effort = selection.cliReasoning;
  const config: Record<string, string> = {};
  if (effort && effort !== "default") {
    if (
      !metadata?.reasoningOptions?.some(({ id }) => id === effort) &&
      !metadata?.reasoningEfforts?.some((value) => value === effort)
    )
      throw terminalHandoffError(
        "TERMINAL_REASONING",
        "Select a reasoning effort supported by this Codex model",
      );
    config.model_reasoning_effort = effort;
  }
  if (selection.fastMode && !metadata?.supportsFastMode)
    throw terminalHandoffError("TERMINAL_FAST", "Fast mode is unavailable for this Codex model");
  if (selection.fastMode !== undefined && metadata?.supportsFastMode) {
    config.service_tier = selection.fastMode ? "priority" : "default";
  }
  return { model, config };
}

/** Per-launch choices replace conflicting defaults while preserving literal prompt arguments. */
export function applyCodexTerminalModel(
  args: readonly string[],
  { model, config }: ReturnType<typeof codexTerminalModelOptions>,
  providerConfig: Readonly<Record<string, string>> = {},
): string[] {
  const overriddenConfig = ["model", ...Object.keys(config)];
  const providerKeys = Object.keys(providerConfig);
  const managedProvider = Object.hasOwn(providerConfig, "model_provider");
  const overridesConfig = (value: string | undefined) => {
    const key = value
      ?.split("=", 1)[0]
      ?.trim()
      .replace(/\s*\.\s*/g, ".")
      .replace(/(^|\.)["']([a-z0-9_-]+)["'](?=\.|$)/gi, "$1$2");
    return key !== undefined && (
      overriddenConfig.includes(key) ||
      providerKeys.some((providerKey) =>
        key === providerKey ||
        key.startsWith(providerKey + ".") ||
        providerKey.startsWith(key + "."),
      )
    );
  };
  const result = ["--model", model];
  for (const [key, value] of Object.entries(config))
    result.push("-c", `${key}=${JSON.stringify(value)}`);
  for (const [key, value] of Object.entries(providerConfig))
    result.push("-c", `${key}=${value}`);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = args[index + 1];
    if (arg === "--") {
      result.push(...args.slice(index));
      break;
    }
    if (arg === "-m" || arg === "--model") {
      if (next !== "--") index += 1;
      continue;
    }
    if (arg.startsWith("--model=") || arg.startsWith("-m")) continue;
    if (managedProvider && arg === "--oss") continue;
    if (managedProvider && arg === "--local-provider") {
      if (next !== "--") index += 1;
      continue;
    }
    if (managedProvider && arg.startsWith("--local-provider=")) continue;
    if ((arg === "-c" || arg === "--config") && overridesConfig(next)) {
      index += 1;
      continue;
    }
    const inlineConfig = arg.match(/^(?:--config=|-c=?)(.+)$/)?.[1];
    if (overridesConfig(inlineConfig)) continue;
    result.push(arg);
  }
  return result;
}
