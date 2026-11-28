import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import type { PluginUiRequest, PluginSlotSnapshot } from "@yomni/contracts";
import { unwrapToolSlotReply } from "../src/shared/tool-slot-transport";
import { expect, it, vi } from "vitest";
import { ToolSlotService } from "../src/main/plugin-surfaces/tool-slot-service";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { SlotInstanceService } from "../../../packages/plugin-host/src/slots/slot-instance-service";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import type { AgentToolView } from "@yomni/contracts/agent-tools";
import { readPluginManifest } from "@yomni/plugin-host/testing";

function fixture() {
  const snapshot: AgentToolView = {
    request: {
      id: "yomni.agent-tools.ui.tool.approval",
      sessionId: "session-a",
      locale: "zh-CN",
      toolCallId: "call-a",
      approvalId: "approval-a",
      tool: {
        name: "terminal_execute",
        input: { command: "echo real" },
        result: JSON.stringify({ command: "echo real", cwd: "/a" }),
      },
    },
    context: {
      sessionId: "session-a",
      projectId: "a",
      workspacePath: "/a",
      runId: "run-a",
    },
    readOnly: true,
  };
  const view = vi.fn(async () => structuredClone(snapshot));
  const plugins = {
    toolSlotCall: vi.fn(async (..._args: any[]) => ({ ok: true })),
  };
  const service = new ToolSlotService(plugins as never, { view });
  const binding = {
    sessionId: "session-a",
    callId: "approval-a",
    phase: "approval" as const,
    locale: "zh-CN",
  };
  return { service, plugins, view, snapshot, binding };
}
it("uses the owner's current tool view and never accepts supplied preview/result data", async () => {
  const f = fixture(),
    { token } = await f.service.open(1, f.binding);
  await f.service.call(1, token, {
    operation: "mount",
    slot: f.snapshot.request.id,
    context: { tool: { result: "FORGED" } },
  });
  const [, input, context, request, readOnly] =
    f.plugins.toolSlotCall.mock.calls[0]!;
  expect(input.context.tool.result).toBeUndefined();
  expect(request.tool).toEqual(f.snapshot.request.tool);
  expect(context).toMatchObject({
    sessionId: "session-a",
    projectId: "a",
    workspacePath: "/a",
  });
  expect(readOnly).toBe(true);
  await expect(
    f.service.call(2, token, { operation: "snapshot", mount: "unused" }),
  ).rejects.toThrow(/closed/);
  await expect(
    f.service.call(1, token, {
      operation: "mount",
      slot: "yomni.agent-tools.ui.tool.result",
      context: {},
    }),
  ).rejects.toThrow(/mismatch/);
});
it("cancels an old approval slot after settlement and still permits disposal", async () => {
  const f = fixture(),
    { token } = await f.service.open(1, f.binding);
  const retired = Object.assign(new Error("Approval no longer pending"), {
    code: "NOT_FOUND",
    source: "tool-presentation",
    retryable: false,
  });
  f.view.mockRejectedValue(retired);
  expect(
    await f.service.callTransport(1, token, {
      operation: "snapshot",
      mount: "old",
    }),
  ).toEqual({ status: "cancelled" });
  expect(
    await f.service.callTransport(1, token, {
      operation: "invoke",
      mount: "old",
      handle: "old",
      command: "terminal.read",
      input: {},
    }),
  ).toEqual({ status: "cancelled" });
  expect(f.plugins.toolSlotCall).not.toHaveBeenCalled();
  expect(f.view).toHaveBeenCalledTimes(2);
  expect(
    await f.service.callTransport(1, token, {
      operation: "dispose",
      mount: "old",
    }),
  ).toEqual({ status: "ok", value: null });
  await expect(f.service.open(1, f.binding)).rejects.toBe(retired);
});
it("refreshes completed output and admission from the current owner view", async () => {
  const f = fixture();
  Object.assign(f.snapshot.request, { id: "yomni.agent-tools.ui.tool.result" });
  Object.assign(f.snapshot.request.tool!, { result: undefined });
  const { token } = await f.service.open(1, {
    ...f.binding,
    phase: "result",
    callId: "call-a",
  });
  await f.service.call(1, token, {
    operation: "mount",
    slot: f.snapshot.request.id,
    context: {},
  });
  expect(f.plugins.toolSlotCall.mock.calls[0]![3].tool.result).toBeUndefined();
  expect(f.plugins.toolSlotCall.mock.calls[0]![4]).toBe(true);
  (f.snapshot as { readOnly: boolean }).readOnly = false;
  Object.assign(f.snapshot.request.tool!, { result: "REAL RESULT" });
  for (const operation of ["snapshot", "update", "mount"] as const) {
    await f.service.call(
      1,
      token,
      operation === "mount"
        ? {
            operation,
            slot: f.snapshot.request.id,
            context: { tool: { result: "FORGED" } },
          }
        : operation === "update"
          ? {
              operation,
              mount: "unused",
              context: { tool: { result: "FORGED" } },
            }
          : { operation, mount: "unused" },
    );
  }
  expect(
    f.plugins.toolSlotCall.mock.calls
      .slice(1)
      .every(
        (call) => call[3].tool.result === "REAL RESULT" && call[4] === false,
      ),
  ).toBe(true);
  expect(f.plugins.toolSlotCall.mock.calls[2]![1].context.tool.result).toBe(
    "REAL RESULT",
  );
  f.service.closeOwner(1);
  expect(f.plugins.toolSlotCall.mock.calls[0]![2].signal.aborted).toBe(true);
});
it("a destroyed window cannot finish opening a late owner view", async () => {
  const f = fixture();
  let release!: () => void;
  f.view.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(f.snapshot);
      }),
  );
  const opening = f.service.open(1, f.binding),
    rejected = expect(opening).rejects.toThrow(/closed/);
  f.service.closeOwner(1);
  release();
  await rejected;
});
it("retains the owner's missing conversation error", async () => {
  const f = fixture();
  f.view.mockRejectedValueOnce(new Error("Conversation unavailable"));
  await expect(
    f.service.open(1, { ...f.binding, sessionId: "session-b" }),
  ).rejects.toThrow(/Conversation/);
});
it("respects a streamed preview's invocation policy and preserves its display data", async () => {
  const f = fixture();
  Object.assign(f.snapshot.request, { id: "yomni.agent-tools.ui.tool.result" });
  Object.assign(f.snapshot.request.tool!, {
    input: { __streamingPreview: { data: { node: "a" } } },
  });
  Object.assign(f.snapshot, { invokeError: "Tool preview is read only" });
  const { token } = await f.service.open(1, {
    ...f.binding,
    phase: "result",
    callId: "call-a",
  });
  await f.service.call(1, token, {
    operation: "mount",
    slot: f.snapshot.request.id,
    context: {},
  });
  expect(
    f.plugins.toolSlotCall.mock.calls[0]![3].tool.input.__streamingPreview.data,
  ).toEqual({ node: "a" });
  expect(f.plugins.toolSlotCall.mock.calls[0]![4]).toBe(true);
  await expect(
    f.service.call(1, token, {
      operation: "invoke",
      mount: "unused",
      handle: "unused",
      command: "terminal.read",
      input: {},
    }),
  ).rejects.toThrow(/read only/);
  expect(f.plugins.toolSlotCall).toHaveBeenCalledTimes(1);
});
it("revokes an old window token when the owner's current workspace relation changes", async () => {
  const f = fixture(),
    { token } = await f.service.open(1, f.binding);
  Object.assign(f.snapshot.context, { projectId: "b" });
  await expect(
    f.service.call(1, token, {
      operation: "mount",
      slot: f.snapshot.request.id,
      context: {},
    }),
  ).rejects.toThrow(/scope changed/);
  expect(f.plugins.toolSlotCall).not.toHaveBeenCalled();
});
it("returns normal cancellation over IPC when close interrupts owner lookup, with idempotent cleanup", async () => {
  const f = fixture(),
    { token } = await f.service.open(1, f.binding);
  let finish!: (value: AgentToolView) => void;
  f.view.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = f.service.callTransport(1, token, {
    operation: "snapshot",
    mount: "old",
  });
  await f.service.callTransport(1, token, { operation: "close" });
  finish(f.snapshot);
  const reply = await pending;
  expect(reply).toEqual({ status: "cancelled" });
  expect(() => unwrapToolSlotReply(reply)).toThrow(/closed/);
  expect(f.plugins.toolSlotCall).not.toHaveBeenCalled();
  expect(
    await f.service.callTransport(1, token, {
      operation: "dispose",
      mount: "old",
    }),
  ).toEqual({ status: "ok", value: null });
  expect(
    await f.service.callTransport(1, token, { operation: "close" }),
  ).toEqual({ status: "ok", value: null });
});
it("rejects a late uncooperative renderer response after owner closure", async () => {
  const f = fixture(),
    { token } = await f.service.open(1, f.binding);
  let finish!: (value: any) => void;
  f.plugins.toolSlotCall.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = f.service.callTransport(1, token, {
    operation: "module",
    mount: "old",
    handle: "old",
  });
  await vi.waitFor(() => expect(f.plugins.toolSlotCall).toHaveBeenCalled());
  f.service.closeOwner(1);
  const next = await f.service.open(1, f.binding);
  expect(await pending).toEqual({ status: "cancelled" });
  finish({ source: "STALE" });
  expect(
    await f.service.callTransport(1, next.token, {
      operation: "snapshot",
      mount: "new",
    }),
  ).toEqual({ status: "ok", value: { ok: true } });
});
it("does not suppress business errors or another sender's access errors", async () => {
  const f = fixture(),
    { token } = await f.service.open(1, f.binding);
  await expect(
    f.service.callTransport(2, token, { operation: "close" }),
  ).rejects.toThrow(/closed/);
  f.plugins.toolSlotCall.mockRejectedValueOnce(new Error("business failure"));
  await expect(
    f.service.callTransport(1, token, { operation: "snapshot", mount: "old" }),
  ).rejects.toThrow("business failure");
  f.plugins.toolSlotCall.mockRejectedValueOnce(
    new DOMException("unrelated abort", "AbortError"),
  );
  await expect(
    f.service.callTransport(1, token, { operation: "snapshot", mount: "old" }),
  ).rejects.toThrow("unrelated abort");
  expect(
    unwrapToolSlotReply({ status: "ok", value: { status: "cancelled" } }),
  ).toEqual({ status: "cancelled" });
});

it("host slots use the common registry, isolate providers, enforce readonly and reject stale handles", async () => {
  const enabled = new Set(["terminal", "other"]);
  const available = (owner: string) => enabled.has(owner);
  const registry = new SlotRegistry(available);
  enabled.add("yomni.agent-tools");
  const manifest = readPluginManifest(
    new URL("../../../plugins/agent-tools/", import.meta.url),
  );
  registry.register(
    "yomni.agent-tools",
    [],
    manifest.declarations?.provides?.slots ?? [],
    [],
  );
  const commands = new CommandRegistry(available, () => []);
  const lifetime = new AbortController();
  const instances = new SlotInstanceService(registry, commands);
  const contents = {
    toolNames: ["terminal_execute"],
    component: { module: "tool", export: "default" },
    props: {},
  };
  const contribution = (owner: string) => ({
    id: owner + ".approval",
    target: {
      slot:
        owner === "terminal"
          ? "yomni.app-tools.ui.tool.approval"
          : "yomni.agent-tools.ui.tool.approval",
      version: 1,
    },
    content: contents,
    commands: [owner + ".read", owner + ".write"],
  });
  for (const owner of enabled) {
    registry.register(owner, [], [], [contribution(owner)]);
    commands.register(
      owner,
      [true, false].map((readOnly) => ({
        id: owner + (readOnly ? ".read" : ".write"),
        title: "test",
        visibility: "private" as const,
        requiredPermissions: [],
        readOnly,
        inputSchema: { type: "object" },
        run: (_input, execution) => execution.request.tool!.result,
      })),
      lifetime.signal,
    );
  }
  const source = {
    key: "host-tool-a",
    owner: "yomni.agent-tools",
    readOnly: true,
    accept: (match: { owner: string }) => match.owner === "terminal",
    context: {
      projectId: "a",
      sessionId: "s",
      runId: "ui",
      signal: lifetime.signal,
    },
    request: {
      id: "yomni.agent-tools.ui.tool.approval",
      locale: "en",
      sessionId: "s",
      tool: { name: "terminal_execute", input: {}, result: "REAL" },
    },
  };
  const invoke = (input: Parameters<SlotInstanceService["call"]>[1]) =>
    instances.call(
      source,
      input,
      async () => "export default function Tool() {}",
    );
  const opened = (await invoke({
    operation: "mount",
    slot: "yomni.agent-tools.ui.tool.approval",
    context: { tool: {}, locale: "en" },
  })) as any;
  expect(opened.snapshot.contributions).toHaveLength(1);
  const handle = opened.snapshot.contributions[0].handle;
  expect(
    await invoke({
      operation: "invoke",
      mount: opened.id,
      handle,
      command: "terminal.read",
      input: {},
    }),
  ).toBe("REAL");
  await expect(
    invoke({
      operation: "invoke",
      mount: opened.id,
      handle,
      command: "terminal.write",
      input: {},
    }),
  ).rejects.toThrow(/Read-only/);
  source.request = {
    ...source.request,
    tool: { ...source.request.tool, result: "UPDATED" },
  };
  expect(
    await invoke({
      operation: "invoke",
      mount: opened.id,
      handle,
      command: "terminal.read",
      input: {},
    }),
  ).toBe("UPDATED");
  enabled.delete("terminal");
  await invoke({ operation: "snapshot", mount: opened.id });
  await expect(
    invoke({ operation: "module", mount: opened.id, handle }),
  ).rejects.toThrow(/Stale/);
  await expect(
    instances.call(
      { ...source, owner: "other", key: "guest" },
      {
        operation: "mount",
        slot: "yomni.agent-tools.ui.tool.approval",
        context: { tool: {}, locale: "en" },
      },
      async () => "",
    ),
  ).rejects.toThrow(/unavailable/);
  lifetime.abort();
});

it("loads a portable tool card only with its bound provider, authentic call and admitted phase", async () => {
  const registry = new SlotRegistry(() => true);
  const available = () => true;
  const commands = new CommandRegistry(available, () => []);
  const ui = new UiRegistry(
    available,
    undefined,
    undefined,
    undefined,
    registry,
  );
  const instances = new SlotInstanceService(
    registry,
    commands,
    undefined,
    () => ui,
  );
  const slot = "yomni.agent-tools.ui.tool.approval";
  registry.register(
    "yomni.agent-tools",
    [],
    [
      {
        id: slot,
        version: 1,
        kind: { id: "yomni.ui.tool.presentation", version: 1 },
        presentation: "tool.approval",
      },
    ],
    [],
  );
  const lifetime = new AbortController();
  const render = vi.fn(async (_request: PluginUiRequest) => ({
    title: "preview",
    children: [],
  }));
  const unmount = vi.fn();
  ui.register(
    "example.tool",
    {
      id: "example.tool.preview",
      slot: "yomni.tool.approval",
      toolNames: ["example_tool"],
      requiredPermissions: [],
      hostRenderer: "card",
      render,
      unmount,
    },
    lifetime.signal,
  );
  const source = {
    key: "recorded",
    owner: "yomni.agent-tools",
    context: {
      sessionId: "s",
      projectId: "p",
      runId: "",
      signal: lifetime.signal,
    },
    request: {
      id: slot,
      sessionId: "s",
      locale: "en",
      toolCallId: "real-call",
      approvalId: "real-approval",
      tool: { name: "example_tool", input: { value: "real" }, result: "later" },
      action: { id: "foreign-action" },
      resource: "foreign",
    },
    readOnly: true,
  };
  const bound = { ...source, accept: () => true };
  const context = {
    tool: { name: "example_tool", input: { value: "real" } },
    locale: "en",
  };
  const loader = vi.fn(async () => "module source");
  const opened = (await instances.call(
    bound,
    { operation: "mount", slot, context },
    loader,
  )) as { id: string; snapshot: PluginSlotSnapshot };
  const handle = opened.snapshot.contributions[0]!.handle;
  const input = { mount: opened.id, handle };
  await expect(
    instances.call(bound, { ...input, operation: "renderView" }, loader),
  ).resolves.toMatchObject({ title: "preview" });
  const request = render.mock.calls[0]![0];
  expect(request).toMatchObject({
    id: "example.tool.preview",
    toolCallId: "real-call",
    approvalId: "real-approval",
    tool: { name: "example_tool", input: { value: "real" } },
  });
  expect(request.tool).not.toHaveProperty("result");
  expect(request).not.toHaveProperty("action");
  expect(request).not.toHaveProperty("resource");
  await expect(
    instances.call(bound, { ...input, operation: "module" }, loader),
  ).resolves.toMatchObject({ source: "module source", export: "default" });
  expect(loader).toHaveBeenCalledWith("example.tool", "card");
  await expect(
    instances.call(
      bound,
      { ...input, operation: "renderView", action: { id: "write" } },
      loader,
    ),
  ).rejects.toThrow("Read-only");
  const unbound = (await instances.call(
    source,
    { operation: "mount", slot, context },
    loader,
  )) as { id: string; snapshot: PluginSlotSnapshot };
  await expect(
    instances.call(
      source,
      {
        mount: unbound.id,
        handle: unbound.snapshot.contributions[0]!.handle,
        operation: "renderView",
      },
      loader,
    ),
  ).rejects.toThrow("authoritative tool binding");
  await instances.call(
    bound,
    { mount: opened.id, operation: "dispose" },
    loader,
  );
  expect(unmount).toHaveBeenCalledTimes(1);
});
