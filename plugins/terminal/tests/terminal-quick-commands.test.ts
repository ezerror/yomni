import { expect, test } from "vitest";
import { quickCommandInput, validQuickCommand } from "../shared/quick-commands";

const command = {
  id: "test",
  revision: 1,
  projectOnly: false,
  label: "Show status",
  command: " git status\r\n\r\n echo done ",
  appendEnter: false,
};

test("insert-only quick commands have no embedded Enter and work across shells", () => {
  expect(quickCommandInput(command, "/bin/bash")).toBe("git status; echo done");
  expect(quickCommandInput(command, "C:\\Windows\\System32\\cmd.exe")).toBe("git status & echo done");
  expect(quickCommandInput({ ...command, appendEnter: true }, "pwsh")).toBe("git status; echo done\r");
});

test("rejects whitespace-only definitions and control characters that could submit input", () => {
  expect(validQuickCommand({ ...command, command: " " })).toBe(false);
  expect(validQuickCommand({ ...command, label: " " })).toBe(false);
  expect(validQuickCommand({ ...command, command: "echo ok\x1b[201~" })).toBe(false);
  expect(validQuickCommand(command)).toBe(true);
});
