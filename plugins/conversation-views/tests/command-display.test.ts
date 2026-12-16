import { expect, it } from "vitest";
import type { ChatMessage } from "@yomni/contracts";
import { cliToolPresentation } from "../ui/features/chat/cliToolPresentation";
import { compactCommandPreview, displayCodexCommand, nativeCommandDetails } from "../ui/features/chat/commandDisplay";

it("shortens the CLI activity preview while preserving the complete launch command in details", () => {
  const command = String.raw`& "C:\Program Files\WindowsApps\ExampleRuntime\codex.exe" inspect`;
  const call = { id: "cmd", name: "cli.commandExecution", input: { command } };
  expect(compactCommandPreview(call)).toBe("codex.exe inspect");
  expect(nativeCommandDetails(call)?.command).toBe(command);
});

it("shows the Windows wrapper payload as a readable multiline script", () => {
  const wrapper = String.raw`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command`;
  expect(
    displayCodexCommand(
      `${wrapper} 'Write-Output ''one''\r\nWrite-Output ''two'''`,
    ),
  ).toBe("Write-Output 'one'\r\nWrite-Output 'two'");
  expect(
    displayCodexCommand(
      `${wrapper} "` + String.raw`Write-Output \"two\"` + '"',
    ),
  ).toBe('Write-Output "two"');
});

it("preserves commands with no recognized PowerShell command wrapper", () => {
  const command = String.raw`"C:\Windows\pwsh.exe" -File ".\script.ps1" -Command "args"`;
  expect(displayCodexCommand(command)).toBe(command);
  expect(displayCodexCommand("echo -Command 'text'")).toBe(
    "echo -Command 'text'",
  );
});

it("prefers the complete script from the native command action", () => {
  const raw = `"C:\\Windows\\pwsh.exe" -NoProfile -Command '$dir = Join-Path (Get-Location) '"'todo-app'; New-Item -Path "'$dir'`;
  const script =
    "$dir = Join-Path (Get-Location) 'todo-app'; New-Item -Path $dir";
  expect(displayCodexCommand(raw, script)).toBe(script);
});

it.each(["cli.commandExecution", "cli.Bash"])("recovers the script when older imports flatten argv (%s)", (name) => {
  const launcher = String.raw`C:\Program Files\WindowsApps\ExampleRuntime\pwsh.exe -Command`;
  const script = "Get-Content first.ts; Get-Content second.ts";
  const call = { id: "command", name, input: { command: `${launcher} ${script}`, displayCommand: script } };
  expect(nativeCommandDetails(call)?.command).toBe(script);
  expect(compactCommandPreview(call)).toBe(script);
  expect(nativeCommandDetails({ ...call, input: { ...call.input, displayCommand: "Get-Content second.ts" } })?.command).toBe(call.input.command);
});

it("shows the complete Linux script from a recorded Codex wrapper", () => {
  const script = "pwd -P; git rev-parse --show-toplevel; git worktree list --porcelain; cat scope-proof.txt";
  expect(displayCodexCommand(`/bin/bash -c '${script}'`, "pwd -P")).toBe(script);
});

it.each(["'\\''", `'"'"'`])("preserves quoted shell arguments and line breaks (%s)", (quote) => {
  const script = "cd '/tmp/a b' &&\nprintf '%s\\n' \"$HOME\" | head -1";
  const escaped = script.replaceAll("'", quote);
  expect(displayCodexCommand(`/usr/bin/bash -lc '${escaped}'`)).toBe(script);
});

it("unwraps a single bare word or escaped double-quoted literal", () => {
  expect(displayCodexCommand("/bin/sh -c pwd")).toBe("pwd");
  expect(displayCodexCommand(String.raw`/bin/bash -c "printf \"%s\\n\" \"\$HOME\""`)).toBe(
    'printf "%s\\n" "$HOME"',
  );
});

it.each([
  "/bin/bash -c 'printf hello' shell-name arg",
  "/bin/bash -c 'pwd' && echo next",
  '/bin/bash -c "echo $HOME"',
  "/bin/bash -c 'unclosed",
  "'/custom/bin/bash' -c 'pwd'",
  "echo /bin/bash -c 'pwd'",
])("preserves ambiguous or nonstandard launchers: %s", (command) => {
  expect(displayCodexCommand(command, "pwd")).toBe(command);
});

const bash = {
  id: "shell",
  name: "cli.Bash",
  input: { command: "printf '%s\\n' one two" },
};

function result(content: string): ChatMessage {
  return { id: "result", role: "tool", toolCallId: bash.id, content, createdAt: "" };
}

it("uses the same native console data for a pending Bash call and its saved result", () => {
  expect(nativeCommandDetails({ ...bash, input: {} })).toEqual({
    command: undefined,
    cwd: undefined,
    output: undefined,
  });
  const running = { ...bash, outputPreview: "one\n" };
  expect(nativeCommandDetails(running)).toMatchObject({
    command: bash.input.command,
    output: "one\n",
  });
  const saved = result(JSON.stringify([
    { type: "text", text: "one\ntwo" },
    { type: "text", text: "three" },
  ]));
  expect(nativeCommandDetails(running, saved)).toMatchObject({
    command: bash.input.command,
    output: "one\ntwo\nthree",
  });
});

it.each([
  '{"stdout":"actual JSON printed by the command"}',
  '[]',
  '[{"type":"text","text":"one"},{"type":"image","source":{}}]',
  '[{"type":"text","text":"truncated',
])("preserves other Bash output as text: %s", (output) => {
  expect(nativeCommandDetails(bash, result(output))?.output).toBe(output);
});

it("keeps plugin results out of the native console path", () => {
  expect(nativeCommandDetails({ ...bash, name: "terminal_execute" })).toBeUndefined();
});

it("labels a provider-confirmed read by its path while retaining full command details", () => {
  const path = "D:/repo/文档/source.txt";
  const activity = { kind: "file-read", path } as const;
  const call = { id: "read", name: "cli.commandExecution", input: { command: "cat source.txt" }, cliActivity: activity };
  expect(compactCommandPreview(call)).toBe(path);
  expect(nativeCommandDetails(call)?.command).toBe("cat source.txt");
  expect(cliToolPresentation(call.name, true, activity)).toEqual({ label: "读取文件", icon: "file" });
  expect(cliToolPresentation(call.name, false, activity)).toEqual({ label: "Read file", icon: "file" });
  expect(cliToolPresentation(call.name, false)).toEqual({ label: "Run command", icon: "terminal" });
});
