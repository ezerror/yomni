import { expect, it } from "vitest";
import type { ChatMessage } from "@yomni/contracts";
import { displayCodexCommand, nativeCommandDetails } from "../ui/features/chat/commandDisplay";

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
