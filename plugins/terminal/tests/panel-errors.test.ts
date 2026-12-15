import { expect, it, vi } from "vitest";
import { activate } from "../src/index";
import { TerminalControl } from "../src/control";
import { ResourceLifetime } from "../../../packages/plugin-host/src/resource-lifetime";
import { readPluginManifest } from "@yomni/plugin-host/testing";
it("returns a terminal view on PTY startup failure and permits retry before a tab exists", async () => {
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
    expect(await ui.render(request, context)).toMatchObject({
      title: expect.stringContaining("终端"),
      data: { startupError: "Cannot create process, error code: 267" },
    });
    expect(ui.act).toBeUndefined();
    expect(ui.commands).toContain("yomni.terminal.input");
    await ui.render(request, context);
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
  } finally {
    controller.abort();
    await host.lifetime.dispose();
    open.mockRestore();
  }
});
