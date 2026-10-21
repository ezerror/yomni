import { describe, expect, it, vi } from "vitest";
import type { PluginUiDescriptor } from "@modera/contracts";
import { collectCommands } from "../apps/desktop/src/renderer/src/app/command-catalog";

describe("command catalog", () => {
  it("collects available workbenches, launchable panels and plugin actions", async () => {
    const openWorkbench = vi.fn(),
      openPanel = vi.fn(),
      runPlugin = vi.fn();
    const commands = collectCommands({
      builtins: [
        {
          id: "builtin.new",
          title: "新对话",
          category: "对话",
          keywords: [],
          kind: "action",
          run() {},
        },
      ],
      pluginCommands: [
        {
          id: "demo.refresh",
          owner: "demo",
          title: "刷新",
          keywords: [],
          kind: "action",
        },
      ],
      workbenches: [
        {
          id: "demo.board",
          owner: "demo",
          slot: "pal.ui.workbench",
          scopeProjectId: "project",
          workbench: {
            title: "Board",
            locales: { "zh-CN": { title: "看板" } },
          },
        } as PluginUiDescriptor & { scopeProjectId: string },
      ],
      panels: [
        {
          id: "demo.files",
          owner: "demo",
          slot: "pal.ui.panel",
          launcher: { title: "Files", locales: { "zh-CN": { title: "文件" } } },
        } as PluginUiDescriptor,
        {
          id: "demo.internal",
          owner: "demo",
          slot: "pal.ui.panel",
        } as PluginUiDescriptor,
      ],
      language: "zh-CN",
      runPlugin,
      openWorkbench,
      openPanel,
    });
    expect(commands.map((item) => [item.id, item.kind])).toEqual([
      ["builtin.new", "action"],
      ["host.workbench.demo.board", "navigation"],
      ["host.panel.demo.files", "navigation"],
      ["demo.refresh", "action"],
    ]);
    expect(commands[1]?.title).toBe("打开看板");
    commands[1]?.run();
    commands[2]?.run();
    await commands[3]?.run();
    expect(openWorkbench).toHaveBeenCalledWith("demo.board");
    expect(openPanel).toHaveBeenCalledWith("demo.files", "文件");
    expect(runPlugin).toHaveBeenCalledWith("demo.refresh");
  });
});
