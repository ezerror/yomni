import type { ApprovalMode } from "@yomni/contracts";
import { piHarnessId, piTerminalService } from "./pi/identity";

export const nativeAgentInstallUrls: Readonly<Record<string, string>> = {
  codex: "https://developers.openai.com/codex/cli/",
  claude: "https://code.claude.com/docs/en/setup",
  opencode: "https://opencode.ai/docs/",
  "trae-cli": "https://docs.trae.cn/cli_get-started-with-trae-cli",
  reasonix: "https://github.com/esengine/DeepSeek-Reasonix",
  kimi: "https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html",
  kiro: "https://kiro.dev/docs/cli/",
  kilo: "https://kilo.ai/docs/cli",
  vibe: "https://github.com/mistralai/mistral-vibe",
};

export const terminalAgentPresets = [
  {
    id: "grok",
    name: "Grok",
    executable: "grok",
    installUrl: "https://x.ai/cli",
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    executable: "copilot",
    installUrl:
      "https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    executable: "gemini",
    installUrl: "https://github.com/google-gemini/gemini-cli",
  },
  {
    id: "pi",
    name: "Pi",
    executable: "pi",
    installUrl: "https://pi.dev/",
    chatHarnessId: piHarnessId,
    terminalHandoff: true,
    terminalProvider: {
      provider: "yomni.model-cli",
      service: piTerminalService,
    },
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    executable: "qwen",
    installUrl: "https://github.com/QwenLM/qwen-code",
  },
] as const;

/** Modes are advertised only when the native TUI has equivalent command-line switches. */
export const terminalApprovalFlags: Readonly<
  Record<string, Partial<Record<ApprovalMode, readonly string[]>>>
> = {
  codex: {
    ask: [
      "--ask-for-approval",
      "on-request",
      "--sandbox",
      "read-only",
      "-c",
      "approvals_reviewer=user",
    ],
    full: ["--dangerously-bypass-approvals-and-sandbox"],
  },
  claude: {
    ask: ["--permission-mode", "default"],
    full: ["--dangerously-skip-permissions"],
  },
};
