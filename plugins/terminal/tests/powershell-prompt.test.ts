import { execFile } from "node:child_process";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { powerShellTerminalDirectory } from "../src/shell";

const execute = promisify(execFile);

it.runIf(process.platform === "win32")(
  "keeps a wrapped default prompt stable without changing profile prompts or remote shells",
  async () => {
    const cwd = await mkdtemp(
      join(tmpdir(), "terminal prompt " + "x".repeat(120)),
    );
    try {
      const exercise = (conpty: boolean) => [
        "function global:prompt { 'PS ' + $pwd.Path + '> ' }",
        powerShellTerminalDirectory(conpty),
        "emit (prompt)",
        "function global:prompt { 'custom ' + $pwd.Path + [Environment]::NewLine + 'λ ' }",
        powerShellTerminalDirectory(conpty),
        "emit (prompt)",
      ];
      const program = [
        "$ErrorActionPreference = 'Stop'",
        "function emit($value) { [Console]::WriteLine('PROMPT=' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value))) }",
        ...exercise(true),
        ...exercise(false),
      ].join("\r\n");
      const { stdout } = await execute(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-NoLogo",
          "-EncodedCommand",
          Buffer.from(program, "utf16le").toString("base64"),
        ],
        { cwd, windowsHide: true, timeout: 8000 },
      );
      const prompts = Array.from(
        stdout.matchAll(/PROMPT=([a-zA-Z0-9+/=]+)/g),
        (match) => Buffer.from(match[1]!, "base64").toString("utf8"),
      );
      const stock = "PS " + cwd + "> ";
      const custom = "custom " + cwd + "\r\nλ ";
      expect(prompts[0]).toContain("\r\n");
      expect(prompts[0]!.replace("\r\n", "")).toBe(stock);
      expect(prompts.slice(1)).toEqual([custom, stock, custom]);
    } finally {
      await rmdir(cwd);
    }
  },
  10000,
);
