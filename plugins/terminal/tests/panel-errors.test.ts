import { expect, it, vi } from "vitest";
import { activate } from "../src/index";
import { TerminalControl } from "../src/control";
import { ResourceLifetime } from "../../../packages/plugin-host/src/resource-lifetime";
import { readPluginManifest } from "@yomni/plugin-host/testing";
it("preserves the PTY startup cause and permits a fresh open before a tab exists", async () => {
  const controller = new AbortController();
  const host = {
    resourcePath: "resource",
    storagePath: "storage",
    signal: controller.signal,
    grantedPermissions: new Set(
      readPluginManifest(new URL("..", import.meta.url)).permissions,
    ),
    withCallPolicy: (_policy: unknown, operation: () => unknown) => operation(),
    lifetime: new ResourceLifetime(controller.signal),
    catalog: { list: () => [], changes: async function* () {} },
    services: { agentLaunch: { call: async () => ({ name: "Agent", executable: "agent", args: [] }) } },
  };
  const open = vi
    .spyOn(TerminalControl.prototype, "open")
    .mockRejectedValue(new Error("Cannot create process, error code: 267"));
  try {
    const contributions = await activate(host as never);
    const ui = contributions!.renderers!.find(
      (item) => item.id === "yomni.terminal.panel",
    )!;
    const context = {
      workspacePath: "missing",
      projectId: "p",
      sessionId: "s",
      runId: "r",
      signal: controller.signal,
    };
    const request = { id: ui.id, sessionId: "s", locale: "zh-CN" };
    await expect(ui.render(request, context)).rejects.toMatchObject({
      code: "TERMINAL_PATH",
      cause: expect.objectContaining({ message: "Cannot create process, error code: 267" }),
    });
    expect(ui.act).toBeUndefined();
    expect(ui.commands).toContain("yomni.terminal.input");
    await expect(ui.render(request, context)).rejects.toMatchObject({ code: "TERMINAL_PATH" });
    expect(open).toHaveBeenCalledTimes(2);

    const agentLaunchTicket = "fixture-ticket";
    await expect(ui.render({ ...request, resource: JSON.stringify({ agentLaunchTicket }) }, context))
      .resolves.toMatchObject({ data: { newLaunchRequired: true } });
    await expect(ui.render({
      ...request,
      resource: JSON.stringify({ agentLaunchTicket, handoffSession: context.sessionId }),
    }, context)).rejects.toMatchObject({
      code: "TERMINAL_PATH",
      cause: expect.objectContaining({ message: "Cannot create process, error code: 267" }),
    });
    host.services.agentLaunch.call = vi.fn().mockRejectedValue(
      Object.assign(new Error("PRIVATE"), { code: "TERMINAL_PENDING" }),
    );
    await expect(ui.render({
      ...request,
      resource: JSON.stringify({ agentLaunchTicket: "retry", handoffSession: context.sessionId }),
    }, context)).rejects.toMatchObject({ code: "TERMINAL_PENDING" });
    expect(open).toHaveBeenCalledTimes(4);
    for (const [code, zh, en] of [
      ["PTY_ENDED", "请新建终端", "Open a new terminal"],
      ["PTY_IN_USE", "请切换到该窗口", "Switch to its other window"],
      ["PTY_ACCOUNT", "请检查当前账号", "Check your account"],
      ["PTY_STORAGE", "请检查本地存储", "Check local storage"],
      ["PTY_WORKSPACE", "请检查项目目录", "Check the project directory"],
      ["PTY_CONNECTION", "请重新打开对话", "Reopen the conversation"],
    ] as const) {
      for (const [locale, hint] of [["zh-CN", zh], ["en", en]] as const) {
        open.mockRejectedValueOnce(Object.assign(new Error("PRIVATE"), { code }));
        const view = await ui.render({ ...request, reconnectOnly: true, locale }, context);
        expect(view).toMatchObject({ data: {
          newLaunchRequired: true, startupError: expect.stringContaining(hint),
        } });
        expect(JSON.stringify(view)).not.toContain("PRIVATE");
      }
    }
  } finally {
    controller.abort();
    await host.lifetime.dispose();
    open.mockRestore();
  }
});
