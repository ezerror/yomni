import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const literal = {
  powershell: (text) => "'" + text.replaceAll("'", "''") + "'",
  bash: (text) =>
    "'" + text.replaceAll("\\", "/").replaceAll("'", "'\\''") + "'",
};

function findGitBash() {
  const locations = execFileSync("where.exe", ["git.exe"], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/);
  return locations.map((path) => join(dirname(path), "..", "bin", "bash.exe"));
}

export async function shellMatrixLaunch(shell, output, fixture) {
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const directory = join(output, `launch ${shell} with spaces`);
  await mkdir(directory);
  const script = join(directory, "agent with spaces.cjs");
  const log = join(directory, "inputs with spaces.log");
  await writeFile(script, await readFile(fixture));
  const args = [process.execPath, script, log, shell];
  if (shell === "powershell") {
    return {
      executable: join(
        system,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      args: [
        "-NoLogo",
        "-NoProfile",
        "-Command",
        "& " + args.map(literal.powershell).join(" "),
      ],
      log,
    };
  }
  if (shell === "cmd") {
    const entry = join(directory, "launch agent.cmd");
    await writeFile(
      entry,
      `@echo off\r\n"${process.execPath}" "%~1" "%~2" cmd\r\n`,
    );
    return {
      executable: join(system, "System32", "cmd.exe"),
      args: ["/d", "/c", "call", entry, script, log],
      log,
    };
  }
  const candidates = findGitBash();
  for (const executable of candidates) {
    try {
      await access(executable);
    } catch {
      continue;
    }
    return {
      executable,
      args: [
        "--noprofile",
        "--norc",
        "-c",
        "exec " + args.map(literal.bash).join(" "),
      ],
      log,
    };
  }
  assert.equal(shell, "git-bash");
  return {
    blocked:
      "Git Bash executable is unavailable beside the installed Git for Windows.",
  };
}
