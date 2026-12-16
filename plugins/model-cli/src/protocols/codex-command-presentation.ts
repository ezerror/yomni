import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const plainWord = /^[\w+./:@\]-]+$/;

// Display-only reconstruction of recorded arguments. Never launch the
// resulting string or substitute it for a command awaiting approval.
function displayWord(value: string): string {
  if (value === "") return "''";
  if (plainWord.test(value)) return value;
  const parts: string[] = [];
  let start = 0;
  let quote: "'" | '"' | undefined;
  const flush = (end: number) => {
    if (end <= start) return;
    const text = value.slice(start, end);
    parts.push(plainWord.test(text) ? text : quote === '"' ? '"' + text.replace(/[\\"]/g, "\\$&") + '"' : "'" + text + "'");
    start = end;
    quote = undefined;
  };
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    const required = c === "'" || c === "\\" ? '"' : c === "^" || c === "$" || c === "!" || c === "\x60" ? "'" : undefined;
    if (c === "^" || (required && quote && required !== quote)) flush(i);
    quote ??= required;
  }
  flush(value.length);
  return parts.join("");
}

const mask = "[REDACTED_SECRET]";
const invalidCommand = "<command included NUL byte>";

function redact(text: string): string {
  if (text.includes("\0")) return invalidCommand;
  return text
    .replace(/(?<![\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}])bearer[ \t]+[\w.~+\/-]{16,}=*/giu, "Bearer " + mask)
    .replace(/sk-[a-zA-Z0-9]{20,}/g, mask)
    .replace(/(?<![\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}])AKIA[A-Z0-9]{16}(?![\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}])/gu, mask)
    .replace(/(?<![\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}])((?:token|password|secret|api[-_]?key)\p{White_Space}*[:=]\p{White_Space}*["']?)[^\p{White_Space}"']{8,}/giu, "$1" + mask);
}

export function recordedCommand(item: Record<string, any>) {
  const argv: unknown = item.command;
  const command = typeof argv === "string" ? redact(argv)
    : Array.isArray(argv) && argv.every(arg => typeof arg === "string")
      ? redact(argv.map(displayWord).join(" ")) : undefined;
  const actions: unknown = item.commandActions ?? item.parsed_cmd;
  const commandActions = Array.isArray(actions) ? actions.map(action => {
    const label = action?.command ?? action?.cmd;
    return {
      type: action?.type, path: action?.path,
      command: command !== invalidCommand && typeof label === "string" ? redact(label) : undefined,
    };
  }) : undefined;
  return { ...item, command, commandActions };
}

// Rollouts may be opened on a different OS. Resolve using the recorded
// directory's syntax only, never the desktop's cwd or current drive.
export function codexReadPath(actions: unknown, cwd: unknown): string | undefined {
  if (!Array.isArray(actions) || actions.length !== 1 || actions[0]?.type !== "read") return;
  const path: unknown = actions[0].path;
  if (typeof cwd !== "string" || !cwd || typeof path !== "string" || !path || path.includes("\0")) return;
  let root = cwd;
  if (/^file:/i.test(root)) {
    try {
      const url = new URL(root);
      const windows = !!url.host || /^\/[a-z]:\//i.test(url.pathname);
      root = fileURLToPath(url, { windows });
    } catch {
      return;
    }
  }
  if (root.includes("\0")) return;
  if (/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(root)) {
    if (/^[a-z]:(?![\\/])/i.test(path) && root.slice(0, 2).toLowerCase() !== path.slice(0, 2).toLowerCase()) return;
    return win32.resolve(root, path).replaceAll("\\", "/");
  }
  if (posix.isAbsolute(root)) return posix.resolve(root, path);
}
