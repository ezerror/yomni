import { unwrapToolSlotReply } from "../src/shared/tool-slot-transport";
import { expect, it, vi } from "vitest";
import { ToolSlotService } from "../src/main/plugin-surfaces/tool-slot-service";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { SlotInstanceService } from "../../../packages/plugin-host/src/slots/slot-instance-service";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { toolPresentationSource } from "../src/main/plugins/embedded/tool-presentation";

function fixture() {
  let active = true;
  const call = {
    id: "call-a",
    name: "terminal_execute",
    input: { command: "echo real" },
    approvalPreview: { command: "echo real", cwd: "/a" },
  };
  const pending = { id: "approval-a", sessionId: "session-a", call };
  const conversation = {
    id: "session-a",
    projectId: "a",
    messages: [] as any[],
    deletedAt: undefined,
  };
  const plugins = {
    toolSlotCall: vi.fn(async (..._args: any[]) => ({ ok: true })),
  };
  const approvals = { list: vi.fn(() => [pending]) };
  const conversations = {
    get: vi.fn(async (id: string) =>
      id === conversation.id ? conversation : undefined,
    ),
  };
  const service = new ToolSlotService(
    plugins as never,
    {
      get: () => ({ id: "a" }),
      workspacePath: () => "/a",
    } as never,
    conversations as never,
    approvals as never,
    {
      activeCall: () => (active ? call : undefined),
      previewCall: () => undefined,
      completedCall: () =>
        active
          ? undefined
          : {
              call,
              content: JSON.stringify({
                status: "completed",
                output: "REAL RESULT",
              }),
            },
    } as never,
  );
  const binding = {
    sessionId: "session-a",
    callId: "approval-a",
    phase: "approval" as const,
    locale: "zh-CN",
  };
  return {
    service,
    plugins,
    approvals,
    conversations,
    conversation,
    call,
    binding,
    complete: () => {
      active = false;
    },
  };
}
it("host approval slot ignores supplied data and uses the pending approval preview", async () => {
  const f = fixture();
  const { token } = await f.service.open(1, f.binding);
  await f.service.call(1, token, {
    operation: "mount",
    slot: "pal.app-tools.ui.tool.approval",
    context: { tool: { result: "FORGED" } },
  });
  const [, input, context, request, readOnly] =
    f.plugins.toolSlotCall.mock.calls[0]!;
  expect(input.context.tool.result).toBeUndefined();
  expect(request.tool.result).toBe(JSON.stringify(f.call.approvalPreview));
  expect(request.tool.input.command).toBe("echo real");
  expect(context).toMatchObject({
    projectId: "a",
    sessionId: "session-a",
    workspacePath: "/a",
  });
  expect(readOnly).toBe(true);
  await expect(
    f.service.call(2, token, { operation: "snapshot", mount: "unused" }),
  ).rejects.toThrow(/closed/);
  await expect(
    f.service.call(1, token, {
      operation: "mount",
      slot: "pal.app-tools.ui.tool.result",
      context: {},
    }),
  ).rejects.toThrow(/mismatch/);
});
it("approval resolution revokes later reads/actions; closing still releases the instance", async () => {
  const f = fixture();
  const { token } = await f.service.open(1, f.binding);
  f.approvals.list.mockReturnValue([]);
  await expect(
    f.service.call(1, token, { operation: "snapshot", mount: "unused" }),
  ).rejects.toThrow(/pending/);
  await f.service.call(1, token, { operation: "close" });
  await expect(
    f.service.call(1, token, { operation: "snapshot", mount: "unused" }),
  ).rejects.toThrow(/closed/);
});
it("running result calls rehydrate completed output rather than keeping the mount's old result", async () => {
  const f = fixture();
  const { token } = await f.service.open(1, {
    ...f.binding,
    phase: "result",
    callId: "call-a",
  });
  await f.service.call(1, token, {
    operation: "mount",
    slot: "pal.app-tools.ui.tool.result",
    context: {},
  });
  expect(f.plugins.toolSlotCall.mock.calls[0]![3].tool.result).toBeUndefined();
  f.complete();
  await f.service.call(1, token, { operation: "snapshot", mount: "unused" });
  expect(f.plugins.toolSlotCall.mock.calls[1]![3].tool.result).toContain(
    "REAL RESULT",
  );
  await f.service.call(1, token, {
    operation: "update",
    mount: "unused",
    context: { tool: { result: "FORGED" } },
  });
  expect(f.plugins.toolSlotCall.mock.calls[2]![1].context.tool.result).toBe(
    f.plugins.toolSlotCall.mock.calls[1]![3].tool.result,
  );
  await f.service.call(1, token, {
    operation: "mount",
    slot: "pal.app-tools.ui.tool.result",
    context: { tool: { result: "FORGED" } },
  });
  expect(f.plugins.toolSlotCall.mock.calls[3]![1].context.tool.result).toBe(
    f.plugins.toolSlotCall.mock.calls[1]![3].tool.result,
  );
  f.service.closeOwner(1);
  expect(f.plugins.toolSlotCall.mock.calls[0]![2].signal.aborted).toBe(true);
});
it("a destroyed window cannot finish opening a late presentation", async () => {
  const f = fixture();
  let release!: () => void;
  f.conversations.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(f.conversation);
      }),
  );
  const opening = f.service.open(1, f.binding);
  const rejected = expect(opening).rejects.toThrow(/closed/);
  f.service.closeOwner(1);
  release();
  await rejected;
});
it("another conversation cannot borrow the pending approval", async () => {
  const f = fixture();
  await expect(
    f.service.open(1, { ...f.binding, sessionId: "session-b" }),
  ).rejects.toThrow(/Conversation/);
});

it("host slots use the common registry, isolate providers, enforce readonly and reject stale handles", async () => {
  const enabled = new Set(["terminal", "other"]);
  const available = (owner: string) => enabled.has(owner);
  const registry = new SlotRegistry(available);
  enabled.add(toolPresentationSource.manifest.id);
  registry.register(
    toolPresentationSource.manifest.id,
    [],
    toolPresentationSource.manifest.declarations!.provides!.slots!,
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
    target: { slot: "pal.app-tools.ui.tool.approval", version: 1 },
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
    owner: toolPresentationSource.manifest.id,
    readOnly: true,
    accept: (match: { owner: string }) => match.owner === "terminal",
    context: {
      projectId: "a",
      sessionId: "s",
      runId: "ui",
      signal: lifetime.signal,
    },
    request: {
      id: "pal.app-tools.ui.tool.approval",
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
    slot: "pal.app-tools.ui.tool.approval",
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
        slot: "pal.app-tools.ui.tool.approval",
        context: { tool: {}, locale: "en" },
      },
      async () => "",
    ),
  ).rejects.toThrow(/unavailable/);
  lifetime.abort();
});

it("a result placeholder before approval is readonly and becomes writable only after admission", async () => {
  const f = fixture();
  // Neither execution nor history has this call yet; only the pending approval does.
  const executor = (f.service as any).executor;
  executor.activeCall = () => undefined;
  executor.completedCall = () => undefined;
  const { token } = await f.service.open(1, {
    ...f.binding,
    phase: "result",
    callId: "call-a",
  });
  await f.service.call(1, token, {
    operation: "mount",
    slot: "pal.app-tools.ui.tool.result",
    context: {},
  });
  expect(f.plugins.toolSlotCall.mock.calls[0]![4]).toBe(true);
  f.approvals.list.mockReturnValue([]);
  executor.activeCall = () => f.call;
  await f.service.call(1, token, { operation: "snapshot", mount: "unused" });
  expect(f.plugins.toolSlotCall.mock.calls[1]![4]).toBe(false);
});
it("mounts a streamed tool preview without allowing commands before execution", async () => {
  const f = fixture();
  f.approvals.list.mockReturnValue([]);
  const executor = (f.service as any).executor;
  executor.activeCall = () => undefined;
  executor.completedCall = () => undefined;
  executor.previewCall = () => ({ id: "call-a", name: "terminal_execute", input: { __streamingPreview: { data: { node: "a" } } } });
  const { token } = await f.service.open(1, { ...f.binding, phase: "result", callId: "call-a" });
  await f.service.call(1, token, { operation: "mount", slot: "pal.app-tools.ui.tool.result", context: {} });
  expect(f.plugins.toolSlotCall.mock.calls[0]![3].tool.input.__streamingPreview.data).toEqual({ node: "a" });
  expect(f.plugins.toolSlotCall.mock.calls[0]![4]).toBe(true);
  await expect(f.service.call(1, token, { operation: "invoke", mount: "unused", handle: "unused", command: "terminal.read", input: {} }))
    .rejects.toThrow(/read only/);
  expect(f.plugins.toolSlotCall).toHaveBeenCalledTimes(1);
});
it("moving a conversation to a different project revokes its old presentation binding", async () => {
  const f = fixture();
  const { token } = await f.service.open(1, f.binding);
  (f.service as any).projects.get = () => ({ id: "b" });
  await expect(
    f.service.call(1, token, {
      operation: "mount",
      slot: "pal.app-tools.ui.tool.approval",
      context: {},
    }),
  ).rejects.toThrow(/scope changed/);
  expect(f.plugins.toolSlotCall).not.toHaveBeenCalled();
});

it("returns normal cancellation over IPC when close interrupts hydration, with idempotent cleanup", async () => {
  const f = fixture();
  const { token } = await f.service.open(1, f.binding);
  let finish!: (value: any) => void;
  f.conversations.get.mockImplementationOnce(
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
  finish(f.conversation);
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
it("rejects late results from an uncooperative presentation after owner closure", async () => {
  const f = fixture();
  const { token } = await f.service.open(1, f.binding);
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
it("disposal cancels outstanding work even after the approval record disappears", async () => {
  const f = fixture();
  const { token } = await f.service.open(1, f.binding);
  f.approvals.list.mockReturnValue([]);
  expect(
    await f.service.callTransport(1, token, {
      operation: "dispose",
      mount: "old",
    }),
  ).toEqual({ status: "ok", value: null });
});
it("does not suppress business errors or another sender's access errors", async () => {
  const f = fixture();
  const { token } = await f.service.open(1, f.binding);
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
