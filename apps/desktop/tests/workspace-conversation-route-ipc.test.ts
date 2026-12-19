import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
import type { PluginSlotRequest, PluginSlotSnapshot } from "@yomni/contracts";
import { WORKSPACE_MODE_SLOT, unwrapHostResult } from "@yomni/contracts";
import { ToolRegistry } from "@yomni/tool-runtime";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { SlotInstanceService } from "../../../packages/plugin-host/src/slots/slot-instance-service";

vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) },
}));
import { ipcMain } from "electron";
import { PluginService } from "../src/main/plugins/plugin-service";
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import { AsyncLocalStorage } from "node:async_hooks";
const WORKSPACE_SHELL_OWNER = "yomni.app-shell";

beforeEach(() => vi.mocked(ipcMain.handle).mockClear());

async function fixture(
  options: { resolverWrites?: boolean; admitResolver?: boolean } = {},
) {
  const source = await builtSource("workbench");
  const workspaceModeKinds = source.manifest.declarations!.provides!.kinds!;
  const workspaceModeSlots = source.manifest.declarations!.provides!.slots!;
  const owner = "example.research";
  const lifetime = new AbortController();
  const available = (id: string) =>
    id === WORKSPACE_SHELL_OWNER || !lifetime.signal.aborted;
  const slots = new SlotRegistry(available);
  const commands = new CommandRegistry(available);
  const instances = new SlotInstanceService(slots, commands);
  slots.register(
    WORKSPACE_SHELL_OWNER,
    workspaceModeKinds,
    workspaceModeSlots,
    [],
  );
  const resolve = vi.fn(async (_input, execution) => {
    expect(execution.context.projectId).toBeUndefined();
    expect(execution.context.sessionId).toBe("");
    return { contextKey: "research" };
  });
  const edit = vi.fn(async () => ({ edited: true }));
  commands.register(
    owner,
    [
      {
        id: `${owner}.resolve`,
        title: "Resolve conversation",
        readOnly: !options.resolverWrites,
        requiredPermissions: [],
        inputSchema: { type: "object" },
        run: resolve,
      },
      {
        id: `${owner}.edit`,
        title: "Edit research",
        readOnly: false,
        requiredPermissions: [],
        inputSchema: { type: "object" },
        run: edit,
      },
    ],
    lifetime.signal,
  );
  const contribution = {
    id: `${owner}.mode`,
    target: { slot: WORKSPACE_MODE_SLOT, version: 1 },
    content: {
      title: "Research",
      component: { module: "mode", export: "default" },
      props: {},
      resolveConversation: `${owner}.resolve`,
    },
    commands: [
      ...(options.admitResolver === false ? [] : [`${owner}.resolve`]),
      `${owner}.edit`,
    ],
  };
  const dispose = slots.register(owner, [], [], [contribution]);
  // Exercise the production service adapter and substrate, without starting OS services.
  const plugins = Object.assign(Object.create(PluginService.prototype), {
    toolRegistry: new ToolRegistry(),
    runtime: { slots, slotInstances: instances },
    operations: new AsyncLocalStorage(),
    onUiChanged: () => () => {},
  }) as PluginService;
  registerPluginUiIpc(plugins, {} as never);
  const handler = vi
    .mocked(ipcMain.handle)
    .mock.calls.slice()
    .reverse()
    .find(([name]) => name === "plugins:slot-call")![1];
  const sender = Object.assign(new EventEmitter(), {
    id: 7,
    mainFrame: {},
    isDestroyed: () => false,
  });
  const event = { sender, senderFrame: sender.mainFrame } as never;
  const call = (request: PluginSlotRequest) =>
    handler(event, {
      slot: WORKSPACE_MODE_SLOT,
      locale: "en",
      request,
    }).then(unwrapHostResult);
  const mount = async () =>
    (await call({
      operation: "mount",
      slot: WORKSPACE_MODE_SLOT,
      context: { locale: "en" },
    })) as { id: string; snapshot: PluginSlotSnapshot };
  const mounted = await mount();
  const invoke = (
    command: string,
    handle = mounted.snapshot.contributions[0]!.handle,
  ) =>
    call({
      operation: "invoke",
      mount: mounted.id,
      handle,
      command,
      readOnly: command.endsWith(".resolve"),
      input: {},
    });
  return {
    owner,
    slots,
    lifetime,
    dispose,
    sender,
    call,
    mount,
    mounted,
    invoke,
    resolve,
    edit,
  };
}

it("rejects a writing command declared as a resolver before invoking its handler", async () => {
  const f = await fixture({ resolverWrites: true });
  await expect(f.invoke(`${f.owner}.resolve`)).rejects.toThrow(
    "Read-only slot cannot execute a writing command",
  );
  expect(f.resolve).not.toHaveBeenCalled();
  expect(await f.invoke(`${f.owner}.edit`)).toEqual({ edited: true });
  expect(f.edit).toHaveBeenCalledOnce();
});

it("reads through a declared resolver without making ordinary UI commands read-only", async () => {
  const f = await fixture();
  expect(await f.invoke(`${f.owner}.resolve`)).toEqual({
    contextKey: "research",
  });
  expect(await f.invoke(`${f.owner}.edit`)).toEqual({ edited: true });
  expect(f.resolve).toHaveBeenCalledOnce();
  expect(f.edit).toHaveBeenCalledOnce();
});

it("requires the resolver command to be admitted by the contribution", async () => {
  const f = await fixture({ admitResolver: false });
  await expect(f.invoke(`${f.owner}.resolve`)).rejects.toThrow(
    "Command not admitted by contribution",
  );
  expect(f.resolve).not.toHaveBeenCalled();
  expect(await f.invoke(`${f.owner}.edit`)).toEqual({ edited: true });
});

it("rejects handles invalidated by a slot update before invoking any command", async () => {
  const f = await fixture();
  const current = (await f.call({
    operation: "update",
    mount: f.mounted.id,
    context: { locale: "zh-CN" },
  })) as PluginSlotSnapshot;
  await expect(f.invoke(`${f.owner}.resolve`)).rejects.toThrow(
    "Stale slot contribution",
  );
  await expect(f.invoke(`${f.owner}.edit`)).rejects.toThrow(
    "Stale slot contribution",
  );
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.edit).not.toHaveBeenCalled();
  expect(
    await f.invoke(`${f.owner}.resolve`, current.contributions[0]!.handle),
  ).toEqual({
    contextKey: "research",
  });
});

it("accepts repeated disposal without releasing another source's live instance", async () => {
  const f = await fixture();
  const request = { operation: "dispose" as const, mount: f.mounted.id };
  const handler = vi
    .mocked(ipcMain.handle)
    .mock.calls.slice()
    .reverse()
    .find(([name]) => name === "plugins:slot-call")![1];
  const other = Object.assign(new EventEmitter(), {
    id: 8,
    mainFrame: {},
    isDestroyed: () => false,
  });
  const otherEvent = { sender: other, senderFrame: other.mainFrame } as never;
  await handler(otherEvent, {
    slot: WORKSPACE_MODE_SLOT,
    locale: "en",
    request: {
      operation: "mount",
      slot: WORKSPACE_MODE_SLOT,
      context: { locale: "en" },
    },
  });
  await expect(
    handler(otherEvent, {
      slot: WORKSPACE_MODE_SLOT,
      locale: "en",
      request,
    }).then(unwrapHostResult),
  ).rejects.toThrow("Slot instance unavailable");
  expect(await f.invoke(`${f.owner}.resolve`)).toEqual({
    contextKey: "research",
  });
  await expect(f.call(request)).resolves.toBeNull();
  await expect(f.call(request)).resolves.toBeNull();
  await expect(f.invoke(`${f.owner}.resolve`)).rejects.toThrow(
    "Plugin UI slot scope changed",
  );
});

it("accepts late disposal after the source lifetime has already removed its instance", async () => {
  const f = await fixture();
  f.sender.emit(
    "did-start-navigation",
    {},
    "https://elsewhere.invalid",
    false,
    true,
  );
  await expect(
    f.call({ operation: "dispose", mount: f.mounted.id }),
  ).resolves.toBeNull();
  await expect(f.invoke(`${f.owner}.resolve`)).rejects.toThrow(
    "Plugin UI slot scope changed",
  );
  const replacement = await f.mount();
  await expect(
    f.call({ operation: "dispose", mount: f.mounted.id }),
  ).resolves.toBeNull();
  await expect(
    f.call({ operation: "snapshot", mount: replacement.id }),
  ).resolves.toMatchObject({ revision: replacement.snapshot.revision });
  await expect(f.invoke(`${f.owner}.resolve`)).rejects.toThrow(
    "Slot instance unavailable",
  );
});

it.each(["destroyed", "navigation", "contributor"] as const)(
  "revokes resolver calls when the %s lifetime ends",
  async (reason) => {
    const f = await fixture();
    if (reason === "destroyed") f.sender.emit("destroyed");
    else if (reason === "navigation")
      f.sender.emit(
        "did-start-navigation",
        {},
        "https://elsewhere.invalid",
        false,
        true,
      );
    else {
      f.lifetime.abort();
      f.dispose();
    }
    await expect(f.invoke(`${f.owner}.resolve`)).rejects.toThrow();
    await expect(f.invoke(`${f.owner}.edit`)).rejects.toThrow();
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.edit).not.toHaveBeenCalled();
  },
);

it("checks every batched snapshot against its own workspace lease", async () => {
  const { sender, mounted } = await fixture();
  const reads = vi
    .mocked(ipcMain.on)
    .mock.calls.slice()
    .reverse()
    .find(([name]) => name === "plugins:slot-reads")![1];
  const reply = vi.fn();
  const input = {
    slot: WORKSPACE_MODE_SLOT,
    locale: "en",
    request: { operation: "snapshot", mount: mounted.id },
  };
  reads({ sender, senderFrame: sender.mainFrame, reply } as never, [
    {
      id: "write",
      input: { ...input, request: { operation: "dispose", mount: mounted.id } },
    },
    { id: "wrong", input: { ...input, sessionId: "other" } },
    { id: "right", input },
  ]);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledTimes(3));
  expect(reply).toHaveBeenCalledWith(
    "plugins:slot-read-result",
    "write",
    expect.objectContaining({ ok: false }),
  );
  expect(reply).toHaveBeenCalledWith(
    "plugins:slot-read-result",
    "wrong",
    expect.objectContaining({ ok: false }),
  );
  expect(reply).toHaveBeenCalledWith(
    "plugins:slot-read-result",
    "right",
    expect.objectContaining({
      ok: true,
      value: expect.objectContaining({ revision: mounted.snapshot.revision }),
    }),
  );
});

it("returns same-turn snapshots together and isolates serialization failures", async () => {
  const { sender, mounted } = await fixture();
  const reads = vi.mocked(ipcMain.on).mock.calls.slice().reverse()
    .find(([name]) => name === "plugins:slot-reads")![1];
  const input = {
    slot: WORKSPACE_MODE_SLOT,
    locale: "en",
    request: { operation: "snapshot", mount: mounted.id },
  };
  const batch = [{ id: "a", input }, { id: "b", input }];
  const reply = vi.fn();
  reads({ sender, senderFrame: sender.mainFrame, reply } as never, batch);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith(
    "plugins:slot-read-results",
    batch.map(({ id }) => ({ id, result: expect.objectContaining({ ok: true }) })),
  ));
  const fallback = vi.fn((channel: string, id: string, result?: { ok: boolean }) => {
    if (channel === "plugins:slot-read-results" || (id === "a" && result?.ok))
      throw new Error("Cannot clone response");
  });
  reads({ sender, senderFrame: sender.mainFrame, reply: fallback } as never, batch);
  await vi.waitFor(() => {
    expect(fallback).toHaveBeenCalledWith("plugins:slot-read-result", "a", expect.objectContaining({ ok: false }));
    expect(fallback).toHaveBeenCalledWith("plugins:slot-read-result", "b", expect.objectContaining({ ok: true }));
  });
});

it("preserves the retryable error for a nested slot still registering during startup", async () => {
  const { sender, mounted, owner, slots } = await fixture();
  const reads = vi
    .mocked(ipcMain.on)
    .mock.calls.slice()
    .reverse()
    .find(([name]) => name === "plugins:slot-reads")![1];
  const slot = owner + ".controls";
  const input = {
    slot: WORKSPACE_MODE_SLOT,
    locale: "en",
    request: {
      operation: "nested",
      mount: mounted.id,
      handle: mounted.snapshot.contributions[0]!.handle,
      request: { operation: "mount", slot, context: {} },
    } satisfies PluginSlotRequest,
  };
  const responses = new Map<string, unknown>();
  const reply = (
    channel: string,
    payload: string | { id: string; result: unknown }[],
    result?: unknown,
  ) => {
    if (typeof payload === "string") {
      expect(channel).toBe("plugins:slot-read-result");
      responses.set(payload, result);
    } else {
      expect(channel).toBe("plugins:slot-read-results");
      for (const item of payload) responses.set(item.id, item.result);
    }
  };
  const event = { sender, senderFrame: sender.mainFrame, reply } as never;
  reads(event, [
    { id: "early", input },
    {
      id: "other",
      input: {
        ...input,
        request: { operation: "snapshot", mount: mounted.id },
      },
    },
  ]);
  await vi.waitFor(() => expect(responses.size).toBe(2));
  expect(responses.get("other")).toMatchObject({ ok: true });
  expect(responses.get("early")).toMatchObject({
    ok: false,
    error: {
      code: "UNAVAILABLE",
      message: "Slot unavailable",
      retryable: true,
    },
  });

  slots.register(
    owner,
    [],
    [{ id: slot, version: 1, kind: { id: "yomni.ui.menu", version: 1 } }],
    [],
  );
  reads(event, [{ id: "retry", input }]);
  await vi.waitFor(() =>
    expect(responses.get("retry")).toMatchObject({
      ok: true,
      value: { snapshot: { contributions: [] } },
    }),
  );
});
