import type { ChatMessage, ToolCall } from "@yomni/contracts";

export function isNativeCommandTool(name: string): boolean {
  return (
    name === "cli.commandExecution" ||
    /^cli\.(Bash|Terminal|Shell|exec_command)$/.test(name)
  );
}

/** Claude tool results may have been stored as an array of protocol text blocks. */
function claudeBashOutput(output: string): string {
  if (!output.trimStart().startsWith("[")) return output;
  try {
    const blocks: unknown = JSON.parse(output);
    if (Array.isArray(blocks) && blocks.length && blocks.every(isPlainTextBlock))
      return blocks.map((block) => block.text).join("\n");
  } catch {
    // Output may be ordinary stdout or a truncated JSON preview.
  }
  return output;
}

function isPlainTextBlock(block: unknown): block is { type: "text"; text: string } {
  return (
    !!block &&
    typeof block === "object" &&
    Object.keys(block).length === 2 &&
    "type" in block &&
    block.type === "text" &&
    "text" in block &&
    typeof block.text === "string"
  );
}

export function nativeCommandDetails(call: ToolCall, result?: ChatMessage) {
  if (!isNativeCommandTool(call.name)) return;
  const input = call.input as
    | { command?: unknown; displayCommand?: unknown; cwd?: unknown }
    | undefined;
  const command = typeof input?.command === "string" ? input.command : undefined;
  const action = typeof input?.displayCommand === "string" ? input.displayCommand.trim() : undefined;
  const output = result?.content ?? call.outputPreview;
  return {
    command: command && (
      restoredPowerShellScript(command, action) ??
      (call.name === "cli.commandExecution" ? displayCodexCommand(command, action) : command)
    ),
    cwd: typeof input?.cwd === "string" ? input.cwd : undefined,
    output: result && call.name === "cli.Bash" && output
      ? claudeBashOutput(output)
      : output,
  };
}

/** Older imports flattened argv. Strip the launcher only if the recorded script proves its boundary. */
function restoredPowerShellScript(command: string, action: string | undefined) {
  const launch = command.trim();
  if (!action || !launch.endsWith(action)) return;
  const prefix = launch.slice(0, -action.length);
  if (/^(?:[a-z]:[\\/]|[\\/]{2})[^"'\r\n;&|<>]+[\\/](?:powershell|pwsh)\.exe\s+(?:(?:-NoLogo|-NoProfile|-NonInteractive|-ExecutionPolicy\s+\w+)\s+)*-(?:Command|c)\s+$/i.test(prefix)) {
    return action;
  }
}

/** Keep launcher paths in the command details and show the executable name in the activity. */
export function compactCommandPreview(call: ToolCall): string | undefined {
  if (call.cliActivity?.kind === "file-read") return call.cliActivity.path;
  const command = nativeCommandDetails(call)?.command?.trim().split(/\r?\n/, 1)[0];
  return command?.replace(
    /^(?:&\s+)?(?:"((?:[a-z]:[\\/]|[\\/]{2}|\/)[^"]+)"|((?:[a-z]:[\\/]|[\\/]{2}|\/)\S+))(?=\s|$)/i,
    (match, quoted: string | undefined, unquoted: string | undefined) => {
      const executable = (quoted ?? unquoted)?.split(/[\\/]/).at(-1);
      return executable ? (executable.includes(" ") ? `"${executable}"` : executable) : match;
    },
  );
}

function posixScript(argument: string): string | undefined {
  if (/^'[^']*'(?:(?:\\'|"'")'[^']*')*$/.test(argument))
    return argument.slice(1, -1).replace(/'(?:\\'|"'")'/g, "'");
  if (/^"(?:[^"\\$`]|\\[\s\S])*"$/.test(argument))
    return argument.slice(1, -1).replace(/\\(["\\$`])|\\\n/g, (_match, escaped: string | undefined) => escaped ?? "");
  if (/^[\w./:+%=-]+$/.test(argument)) return argument;
}

/** Display complete native script arguments while retaining the recorded launch input. */
export function displayCodexCommand(command: string, action?: string): string {
  const posix = command.match(
    /^\s*\/(?:usr\/(?:local\/)?)?bin\/(?:bash|dash|sh|zsh)\s+-l?c\s+([\s\S]+?)\s*$/,
  );
  if (posix?.[1]) return posixScript(posix[1]) || command;

  const wrapper = command.match(
    /^\s*(?:"([^"]+)"|([^\s"]+))\s+(?:(?:-NoLogo|-NoProfile|-NonInteractive|-ExecutionPolicy\s+\w+)\s+)*-(?:Command|c)\s+([\s\S]+)$/i,
  );
  if (!wrapper) return command;
  const executable = wrapper[1] ?? wrapper[2] ?? "";
  if (
    !/^(?:[a-z]:[\\/]|[\\/]{2}).*[\\/](?:powershell|pwsh)\.exe$/i.test(
      executable,
    )
  )
    return command;
  if (action) return action;
  const script = wrapper[3]!.trim();
  if (script.startsWith("'") && script.endsWith("'"))
    return script.slice(1, -1).replaceAll("''", "'") || command;
  if (script.startsWith('"') && script.endsWith('"'))
    return script.slice(1, -1).replace(/\\(?=")|`(?=")/g, "") || command;
  return script;
}
