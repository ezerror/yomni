import type { ConnectionAdapter } from "../adapter";
import { CodexAdapter } from "./codex-adapter";
import { ClaudeAdapter } from "./claude-adapter";
import { AcpAdapter, type AcpDefinition } from "./acp-adapter";
import { openCodeActivity } from "../protocols/opencode-activity";
import { openCodeFolderRefusal } from "../protocols/acp-reopen";
import { kiroLaunch } from "./kiro-launch";
import { inspectOpenCodeModels, openCodeEnv } from "./opencode-launch";
import { grokExtensions } from "../protocols/grok-acp";
import { cursorConfigDir, cursorExtensions, cursorToolFormat } from "../protocols/cursor-acp";
import { antigravityExtensions, antigravityToolFormat } from "../protocols/antigravity-acp";
import { kimiToolFormat, kiroToolFormat, openCodeToolFormat } from "../protocols/acp-tool-format";

/** Vendor differences are data; ACP lifecycle and event parsing are shared. */
const acpDefinitions: readonly AcpDefinition[] = [
  {
    id: "custom-acp",
    name: "Custom ACP",
    executable: "",
    args: [],
    providerId: "custom",
  },
  {
    id: "cursor",
    name: "Cursor",
    executable: "cursor-agent",
    args: ["--disable-auto-update", "acp"],
    get env() { return { CURSOR_CONFIG_DIR: cursorConfigDir() }; },
    extensions: cursorExtensions,
    toolFormat: cursorToolFormat,
    providerId: "custom",
  },
  {
    id: "antigravity",
    name: "Antigravity",
    executable: "agy",
    args: ["acp"],
    env: { AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    extensions: antigravityExtensions,
    toolFormat: antigravityToolFormat,
    providerId: "custom",
  },
  {
    id: "grok",
    name: "Grok",
    executable: "grok",
    args: ["agent", "stdio"],
    extensions: grokExtensions,
    providerId: "custom",
  },
  {
    id: "opencode",
    env: openCodeEnv,
    inspectModels: inspectOpenCodeModels,
    activity: openCodeActivity,
    sessionInOtherFolder: openCodeFolderRefusal,
    toolFormat: openCodeToolFormat,
    name: "OpenCode",
    executable: "opencode",
    args: ["acp"],
    providerId: "custom",
  },
  {
    id: "trae-cli",
    name: "Trae CLI",
    executable: "traecli",
    args: ["acp", "serve"],
    providerId: "custom",
  },
  {
    id: "reasonix",
    name: "DeepSeek Reasonix",
    executable: "reasonix",
    args: ["acp"],
    providerId: "deepseek",
  },
  {
    id: "kimi",
    env: { KIMI_CODE_NO_AUTO_UPDATE: "1" },
    toolFormat: kimiToolFormat,
    name: "Kimi CLI",
    executable: "kimi",
    args: ["acp"],
    providerId: "moonshot",
  },
  {
    id: "kiro",
    resolveLaunch: kiroLaunch,
    toolFormat: kiroToolFormat,
    name: "Kiro CLI",
    executable: "kiro-cli",
    args: ["acp"],
    providerId: "custom",
  },
  {
    id: "kilo",
    env: { KILO_ENABLE_QUESTION_TOOL: "false" },
    toolFormat: openCodeToolFormat,
    name: "Kilo Code",
    executable: "kilo",
    args: ["acp"],
    providerId: "custom",
  },
  {
    id: "vibe",
    name: "Mistral Vibe",
    executable: "vibe-acp",
    args: [],
    providerId: "mistral",
  },
];
export function createAdapters(
  root: string,
  openUrl: (url: string) => Promise<void>,
): ConnectionAdapter[] {
  return [
    new CodexAdapter(root, openUrl),
    new ClaudeAdapter(),
    ...acpDefinitions.map((def) => new AcpAdapter(def, root)),
  ];
}
