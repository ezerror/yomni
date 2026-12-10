import { expect, it, vi } from "vitest";
import { registerFileNavigation } from "../src/main/plugins/navigation/file-navigation-service";
import type { PluginRuntime } from "@yomni/plugin-host";
it("normalizes only the path and forwards file positions to any provider", async () => {
  let command: any;
  const execute = vi.fn(async (..._args: unknown[]) => ({ opened: true }));
  registerFileNavigation({
    providers: { register: vi.fn(), execute },
    commands: {
      register: (_owner: string, commands: any[]) => {
        command = commands[0];
      },
    },
  } as unknown as PluginRuntime);
  await command.run(
    { path: "src/app.ts", line: 150, column: 3, endLine: 152 },
    { context: { workspacePath: "D:/project" }, request: {} },
  );
  expect(execute.mock.calls[0]?.[3]).toEqual({
    path: "D:\\project\\src\\app.ts",
    line: 150,
    column: 3,
    endLine: 152,
  });
  await command.run(
    { path: "index.html", preview: true },
    { context: { workspacePath: "D:/project" }, request: {} },
  );
  expect(execute.mock.calls[1]?.[3]).toEqual({
    path: "D:\\project\\index.html",
    preview: true,
  });
});
