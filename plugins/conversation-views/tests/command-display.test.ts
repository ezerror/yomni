import { expect, it } from "vitest";
import { displayCodexCommand } from "../ui/features/chat/commandDisplay";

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
