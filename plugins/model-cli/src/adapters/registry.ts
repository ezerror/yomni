import type { ConnectionAdapter } from "../adapter";
import { CodexAdapter } from "./codex-adapter";
import { ClaudeAdapter } from "./claude-adapter";
import { AcpAdapter, type AcpDefinition } from "./acp-adapter";
import { openCodeActivity } from "../protocols/opencode-activity";
import { droidActivity } from "../protocols/droid-activity";
import { openCodeFolderRefusal } from "../protocols/acp-reopen";
import { kiroLaunch } from "./kiro-launch";
import { inspectKiloModels, inspectOpenCodeModels, kiloEnv, openCodeEnv } from "./opencode-launch";
import { grokExtensions } from "../protocols/grok-acp";
import { grokActivity } from "../protocols/grok-activity";
import { clineToolFormat } from "../protocols/cline-acp";
import { hermesExtensions, hermesToolFormat } from "../protocols/hermes-acp";
import { clineHome, grokHome, hermesHome, kimiHome, kiroHome, xdgDataHome } from "../native-session-home";
import { antigravityPrompt, grokRules, instructionFile, kiroSteering } from "../protocols/acp-instructions";
import { copilotHome, copilotToolFormat, droidToolFormat, factoryHome, qwenExtensions, qwenHome, qwenToolFormat } from "../protocols/vendor-acp";
import { cursorConfigDir, cursorExtensions, cursorToolFormat } from "../protocols/cursor-acp";
import { antigravityExtensions, antigravityToolFormat } from "../protocols/antigravity-acp";
import { kimiToolFormat, kiroToolFormat, openCodeToolFormat } from "../protocols/acp-tool-format";

/** Vendor differences are data; ACP lifecycle and event parsing are shared. */
const acpDefinitions: readonly AcpDefinition[] = [
  {
    id: "cline", name: "Cline", executable: "cline", args: ["--acp"], providerId: "custom",
    workspaceRule: ".cline/rules/yomni.md",
    get env() { return { CLINE_DIR: clineHome(), CLINE_SESSION_BACKEND_MODE: "local" }; },
    manualCatalog: true, toolFormat: clineToolFormat,
    extensions: { nativeRoot: clineHome, dropsPromptImages: true },
  },
  {
    id: "hermes", name: "Hermes", executable: "hermes", args: ["acp"], providerId: "custom",
    workspaceRule: ".hermes.md",
    get env() { return { HERMES_HOME: hermesHome() }; },
    manualCatalog: true, toolFormat: hermesToolFormat, extensions: hermesExtensions,
  },
  {
    id: "copilot", name: "GitHub Copilot", executable: "copilot", args: ["--acp"], providerId: "custom",
    instructionLaunch: instructionFile("copilot"),
    get env() { return { COPILOT_HOME: copilotHome(), COPILOT_ALLOW_ALL: undefined }; },
    manualCatalog: true, extensions: { nativeRoot: copilotHome }, toolFormat: copilotToolFormat,
  },
  {
    id: "qwen-code", name: "Qwen Code", executable: "qwen", args: ["--acp"], providerId: "custom",
    workspaceRule: "QWEN.md",
    get env() { return { QWEN_HOME: qwenHome() }; },
    manualCatalog: true, extensions: qwenExtensions, toolFormat: qwenToolFormat,
  },
  {
    id: "droid", name: "Droid", executable: "droid", args: ["exec", "--output-format", "acp"], providerId: "custom",
    instructionLaunch: instructionFile("droid"),
    get env() { return { FACTORY_HOME_OVERRIDE: factoryHome(), DROID_DISABLE_AUTO_UPDATE: "true", FACTORY_DROID_AUTO_UPDATE_ENABLED: "false" }; },
    manualCatalog: true, toolFormat: droidToolFormat, activity: droidActivity,
    extensions: {
      nativeRoot: factoryHome,
      permissionModes: { ask: "normal", smart: "auto-medium", full: "auto-high" },
    },
  },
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
    keepRicherListings: true,
    args: ["acp"],
    env: { AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    extensions: { ...antigravityExtensions, instructionMeta: antigravityPrompt },
    toolFormat: antigravityToolFormat,
    providerId: "custom",
  },
  {
    id: "grok",
    name: "Grok",
    executable: "grok",
    args: ["agent", "stdio"],
    extensions: { ...grokExtensions, instructionMeta: grokRules, nativeRoot: grokHome },
    activity: grokActivity,
    providerId: "custom",
  },
  {
    id: "opencode",
    extensions: { nativeRoot: xdgDataHome },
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
    extensions: { nativeRoot: kimiHome },
    workspaceRule: ".kimi-code/AGENTS.md",
    env: { KIMI_CODE_NO_AUTO_UPDATE: "1" },
    toolFormat: kimiToolFormat,
    name: "Kimi CLI",
    executable: "kimi",
    args: ["acp"],
    providerId: "moonshot",
  },
  {
    id: "kiro",
    extensions: {instructionMeta: kiroSteering, nativeRoot: kiroHome},
    resolveLaunch: kiroLaunch,
    toolFormat: kiroToolFormat,
    name: "Kiro CLI",
    executable: "kiro-cli",
    args: ["acp"],
    providerId: "custom",
  },
  {
    id: "kilo",
    extensions: { nativeRoot: xdgDataHome },
    instructionLaunch: instructionFile("kilo"),
    env: kiloEnv,
    inspectModels: inspectKiloModels,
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
