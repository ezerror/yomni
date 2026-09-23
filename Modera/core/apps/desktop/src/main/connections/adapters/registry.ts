import type { ConnectionAdapter } from "../adapter";
import { CodexAdapter } from "./codex-adapter";
import { ClaudeAdapter } from "./claude-adapter";
import { AcpAdapter, type AcpDefinition } from "./acp-adapter";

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
    id: "opencode",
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
    name: "Kimi CLI",
    executable: "kimi",
    args: ["acp"],
    providerId: "moonshot",
  },
  {
    id: "kiro",
    name: "Kiro CLI",
    executable: "kiro-cli",
    args: ["acp"],
    providerId: "custom",
  },
  {
    id: "kilo",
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
