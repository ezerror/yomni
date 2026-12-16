import { dirname, isAbsolute } from "node:path";
import type { HistoryRecord } from "./session-history";
import { historyNativeHome } from "./native-session-home";

export interface HistoryResume {
  agentId: string;
  executable: string;
  args: readonly string[];
  cwd: string;
  env?: Record<string, string>;
  nativeThread?: { home: string; id: string };
}

/** Grok accepts non-UUID targets as titles, which can silently select another session. */
export function hasNativeTarget(record: HistoryRecord) {
  return record.entry.agent !== "grok" || /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(record.id);
}

/** Launches use these argument arrays directly. Shell formatting is only for the clipboard. */
export function sessionResume(record: HistoryRecord): HistoryResume | undefined {
  const { entry, id, path, root } = record;
  if (record.ownedChat || !hasNativeTarget(record)) return;
  if (!entry.cwd || !isAbsolute(entry.cwd) || !entry.messageCount || !/^[\w.][\w.:@-]*$/.test(id)) return;
  const home = historyNativeHome(record);
  const base = { agentId: entry.agent, executable: entry.agent, cwd: entry.cwd,
    ...(home && { nativeThread: { home, id } }) };
  switch (entry.agent) {
    case "codex": return { ...base, args: ["resume", id], env: { CODEX_HOME: root } };
    case "claude": return { ...base, args: ["--resume", id], env: { CLAUDE_CONFIG_DIR: root } };
    case "copilot": return { ...base, args: ["--resume=" + id], env: { COPILOT_HOME: root } };
    case "pi": return { ...base, args: ["--session", path], env: { PI_CODING_AGENT_DIR: root } };
    case "omp": return { ...base, args: ["--resume", path], env: { OMP_CODING_AGENT_DIR: root } };
    case "prime-agent": return { ...base, args: ["--resume", path] };
    case "cursor": return { ...base, executable: "cursor-agent", args: ["--resume", id] };
    case "rovo": return { ...base, executable: "acli", args: ["rovodev", "run", "--restore", id] };
    case "kimi": return { ...base, args: ["--session", id], env: { KIMI_CODE_HOME: root } };
    case "muse": return { ...base, args: ["resume", id] };
    case "kiro": return { ...base, executable: "kiro-cli", args: ["chat", "--resume-id", id],
      env: { KIRO_HOME: dirname(dirname(root)) } };
    case "jcode": return { ...base, args: ["--resume", id] };
    case "hermes": return { ...base, args: ["--resume", id], env: { HERMES_HOME: record.database ? dirname(path) : root } };
    case "grok": return { ...base, args: ["--resume", id], env: { GROK_HOME: dirname(root) } };
    case "droid": return { ...base, args: ["--resume", id], env: { FACTORY_HOME_OVERRIDE: dirname(root) } };
    case "devin":
    case "openclaw": return { ...base, args: ["--resume", id] };
    case "cline": {
      const home = historyNativeHome(record);
      return { ...base, args: ["--id", id], env: home ? { CLINE_DIR: home } : { CLINE_SESSION_DATA_DIR: root } };
    }
    case "antigravity": return { ...base, executable: "agy", args: ["--conversation", id] };
    case "opencode": return { ...base, args: ["--session", id], env: { XDG_DATA_HOME: dirname(dirname(path)) } };
    case "qoder": return { ...base, executable: "qodercli", args: ["--resume", id] };
    case "gemini":
    case "zcode":
    case "codebuddy": return { ...base, args: ["--resume", id] };
  }
}

export function resumeCommand(launch: HistoryResume, platform = process.platform): string {
  if (platform === "win32") {
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
    const setup = Object.entries(launch.env ?? {}).map(([key, value]) => "$env:" + key + " = " + quote(value));
    return [ "Set-Location -LiteralPath " + quote(launch.cwd), ...setup,
      "& " + [launch.executable, ...launch.args].map(quote).join(" "),
    ].join("; ");
  }
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const env = Object.entries(launch.env ?? {}).map(([key, value]) => key + "=" + quote(value));
  return "cd -- " + quote(launch.cwd) + " && " + [...env, ...[launch.executable, ...launch.args].map(quote)].join(" ");
}

export function sessionTerminalFork(record: HistoryRecord): HistoryResume | undefined {
  const resume = sessionResume(record);
  if (!resume || record.parentId) return;
  // A fork reads the source but writes a new native thread.
  const { nativeThread: _source, ...launch } = resume;
  switch (record.entry.agent) {
    case "codex": return { ...launch, args: ["fork", record.id] };
    case "claude":
    case "grok": return { ...launch, args: [...launch.args, "--fork-session"] };
    case "pi": return { ...launch, args: ["--fork", record.path] };
  }
}
