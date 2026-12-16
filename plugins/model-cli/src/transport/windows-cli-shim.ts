import { win32 } from "node:path";

type CliShim =
  | { kind: "direct"; target: string }
  | { kind: "node"; script: string; nodePathPrefix?: string };

// Only unwrap known forwarding forms. Looking for a quoted file anywhere
// would lose interpreter flags, argument selection and conditional targets.
function relativeTarget(token: string) {
  const path = /^"(?:%dp0%|%~dp0)[\\/]?([^"]+)"$/i.exec(token)?.[1];
  return path && !win32.isAbsolute(path) && !/[%^|<>:\0]/.test(path) ? path : undefined;
}

export function parseWindowsCmdShim(text: string): CliShim | null {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let i = 0;
  const take = (value: string) => {
    if (lines[i]?.toLowerCase() !== value) return false;
    i++;
    return true;
  };
  const finished = (shim: CliShim) => i === lines.length ? shim : null;
  take("@echo off");
  if (take("goto start") && ![":find_dp0", "set dp0=%~dp0", "exit /b", ":start",
    "setlocal", "call :find_dp0"].every(take)) return null;
  take("@setlocal");
  const single = /^@?("node"\s+)?("[^"]+")\s+%\*$/i.exec(lines[i] ?? "");
  if (single) {
    const path = relativeTarget(single[2]!);
    if (!path) return null;
    i++;
    if (single[1]) return finished({ kind: "node", script: path });
    return /\.(exe|com)$/i.test(path) ? finished({ kind: "direct", target: path }) : null;
  }

  let prefix: string | undefined;
  if (take("@if not defined node_path (")) {
    prefix = /^@set "node_path=([^"%]+)"$/i.exec(lines[i++] ?? "")?.[1];
    if (!prefix || !take(") else (")) return null;
    const alternate = /^@set "node_path=([^"]+)"$/i.exec(lines[i++] ?? "")?.[1];
    if (alternate !== prefix + ";%NODE_PATH%" || !take(")")) return null;
  }
  const check = /^@?if exist ("[^"]+") \($/i.exec(lines[i++] ?? "")?.[1];
  if (!check || relativeTarget(check)?.toLowerCase() !== "node.exe") return null;
  const strip = "set pathext=%pathext:;.js;=;%";
  if (take('set "_prog=' + check.slice(1, -1).toLowerCase() + '"')) {
    if (!take(") else (") || !take('set "_prog=node"') || !take(strip) || !take(")")) return null;
    const match = /^endlocal & goto #_undefined_# 2>nul \|\| title %comspec% & "%_prog%"\s+("[^"]+")\s+%\*$/i.exec(lines[i++] ?? "");
    const script = match && relativeTarget(match[1]!);
    return script ? finished({ kind: "node", script, ...(prefix && { nodePathPrefix: prefix }) }) : null;
  }
  const first = /^("[^"]+")\s+("[^"]+")\s+%\*$/.exec(lines[i++] ?? "");
  if (!first || first[1] !== check || !take(") else (")) return null;
  if (!take("setlocal")) take("@setlocal");
  if (!take(strip) && !take("@" + strip)) return null;
  const second = /^node\s+("[^"]+")\s+%\*$/i.exec(lines[i++] ?? "");
  const script = relativeTarget(first[2]!);
  if (!script || second?.[1] !== first[2] || !take(")")) return null;
  return finished({ kind: "node", script, ...(prefix && { nodePathPrefix: prefix }) });
}
