import {
  unwrapHostResult,
  type HostResult,
  type PluginSlotRequest,
  type PluginUiRequest,
  type ToolContext,
} from "@yomni/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { EventEmitter } from "node:events";
const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  windows: new Map<number, { id: number; isDestroyed(): boolean }>(),
}));
vi.mock("electron", () => ({
  app: { on: vi.fn() },
  BrowserWindow: {
    fromWebContents: (sender: { id: number }) =>
      ipc.windows.get(sender.id) ?? {},
    getAllWindows: () => [],
  },
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => any) =>
      ipc.handlers.set(name, handler),
    on() {},
  },
}));
import {
  FrontendServiceBroker,
  PluginRuntime,
  ServiceError,
} from "@yomni/plugin-host";
import { registerSurfaces } from "../src/main/plugin-surfaces/register-surfaces";
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { PanelBinding } from "../src/main/plugin-surfaces/panel-binding";
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";
import { unwrapHostPanelReply } from "../src/shared/host-panel-transport";
import { unwrapToolSlotReply } from "../src/shared/tool-slot-transport";
import { currentNativeWindow } from "../src/main/platform/native-window-context";
import { AGENT_TOOL_PRESENTATION_SLOTS } from "@yomni/contracts/agent-tools";
import {
  createFrontendServiceHandle,
  createFrontendServiceTransport,
} from "../../../packages/plugin-sdk/src/frontend-services";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  ipc.handlers.clear();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  ipc.windows.clear();
});
async function fixture() {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  cleanups.push(() => runtime.close());
  const listeners = new Set<(value: unknown) => void>();
  const nativeOpened: number[] = [],
    nativeClosed: number[] = [];
  let pulls = 0,
    returns = 0;
  runtime.add({
    manifest: {
      id: "example.data",
      name: "Data",
      apiVersion: 1,
      version: "1.0.0",
      main: "data.js",
      permissions: [],
      declarations: {},
      provides: {
        "example.data.api": { contract: "example.data", apiVersion: 1 },
      },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "example.data.api": {
            contract: "example.data",
            apiVersion: 1,
            methods: {
              snapshot: {
                call: async () => {
                  for (const listener of listeners) listener({ revision: 1 });
                  return { revision: 1 };
                },
              },
              conflict: {
                call: async () => {
                  throw Object.assign(new Error("Changed elsewhere"), {
                    code: "CONFLICT",
                    source: "example.data",
                    retryable: true,
                  });
                },
              },
              echo: { call: async (input) => input },
              nativeWindow: {
                call: async () => {
                  await new Promise<void>((resolve) => setImmediate(resolve));
                  return currentNativeWindow().id;
                },
              },
              nativeSequence: {
                call: async () => undefined,
                stream: (): AsyncIterableIterator<unknown> => ({
                  [Symbol.asyncIterator]() {
                    return this;
                  },
                  async next() {
                    await new Promise<void>((resolve) => setImmediate(resolve));
                    return { done: false, value: currentNativeWindow().id };
                  },
                  async return() {
                    await Promise.resolve();
                    nativeClosed.push(currentNativeWindow().id);
                    return { done: true, value: undefined };
                  },
                }),
              },
              stream: {
                call: async () => undefined,
                stream: (): AsyncIterableIterator<unknown> => ({
                  [Symbol.asyncIterator]() {
                    return this;
                  },
                  next: async () => ({ done: false, value: ++pulls }),
                  return: async () => {
                    ++returns;
                    return { done: true, value: undefined };
                  },
                }),
              },
            },
            events: {
              changed: {
                subscribe: (emit) => {
                  listeners.add(emit);
                  return () => listeners.delete(emit);
                },
              },
              nativeChanged: {
                subscribe: () => {
                  nativeOpened.push(currentNativeWindow().id);
                  return () => {};
                },
              },
            },
          },
        },
      }),
    }),
  });
  const owner = "example.page";
  const consumer = {
    id: owner,
    name: "Page",
    apiVersion: 1 as const,
    version: "1.0.0",
    main: "page.js",
    permissions: [],
    declarations: {},
    consumes: {
      data: { contract: "example.data", apiVersion: 1, autoBind: true },
    },
  };
  runtime.add({
    manifest: consumer,
    load: async () => ({ async activate() {} }),
  });
  await runtime.reconcile(new Set(["example.data", owner]));
  let enabled = true;
  const changed = new Set<(event: { owner: string }) => void>();
  const plugins = {
    registerHostCommands() {},
    resourceSignal: (actual: string) => runtime.lifetime(actual).signal,
    uiList: () =>
      enabled
        ? [
            {
              id: "example.page.view",
              owner,
              slot: "yomni.ui.workbench",
              hostRenderer: "main",
            },
          ]
        : [],
    frontendServiceHandle: vi.fn(
      (actual: string, alias: string, scope: { projectId?: string }) => {
        if (actual !== owner || alias !== "data")
          throw new Error("Frontend service must be a declared data service");
        return runtime.serviceHandle(actual, alias, scope.projectId);
      },
    ),
    hostRenderer: async () => "module",
    configurationDirectory: async () => undefined,
    uiRequest: async () => ({ title: "Page", children: [] }),
    onUiChanged: (listener: (event: { owner: string }) => void) =>
      changed.add(listener),
  };
  const sender = Object.assign(new EventEmitter(), {
    id: 7,
    mainFrame: {},
    isDestroyed: () => false,
  });
  const event = { sender, senderFrame: sender.mainFrame };
  return {
    runtime,
    owner,
    plugins,
    sender,
    event,
    listeners,
    nativeOpened,
    nativeClosed,
    pulls: () => pulls,
    returns: () => returns,
    disable: () => {
      enabled = false;
      for (const listener of changed) listener({ owner });
    },
  };
}

it.each(["aborted-signal", "cancelled-lookup"])(
  "returns structured cancellation for a late native UI request (%s) while preserving live faults",
  async (mode) => {
    const host = await fixture();
    const controller = new AbortController();
    let unknown = false;
    let closed = false;
    const failure = new Error("provider view failed");
    const uiRequest = vi.fn(async () => {
      throw failure;
    });
    Object.assign(host.plugins, { uiRequest });
    ipc.windows.set(host.sender.id, { id: 2, isDestroyed: () => false });
    registerPluginUiIpc(
      host.plugins as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      () => {
        if (unknown) throw new Error("Unknown native frontend");
        if (closed && mode === "cancelled-lookup")
          throw new ServiceError("CANCELLED", "Application frontend closed");
        return controller.signal;
      },
    );
    const request = () =>
      ipc.handlers.get("plugins:ui-request")!(host.event, {
        id: "example.page.view",
        sessionId: "",
        locale: "en",
      });
    await expect(request()).rejects.toBe(failure);
    expect(uiRequest).toHaveBeenCalledOnce();
    closed = true;
    controller.abort(
      new ServiceError("CANCELLED", "Application frontend closed"),
    );
    await expect(request()).resolves.toMatchObject({
      ok: false,
      error: { code: "CANCELLED", source: "plugin-service", retryable: false },
    });
    expect(uiRequest).toHaveBeenCalledOnce();
    unknown = true;
    await expect(request()).rejects.toThrow("Unknown native frontend");
  },
);

it("guest IPC binds real sender and epoch, keeps registration ahead of snapshot and revokes a switched page", async () => {
  const host = await fixture();
  const binding = new PanelBinding();
  const entry = {
    id: "surface",
    owner: host.owner,
    projectId: "project",
    request: { id: "example.page.view", sessionId: "bound-session" },
    panelBinding: binding,
    parent: { isDestroyed: () => false },
    view: { webContents: host.sender },
    queuedRequests: 0,
    calls: 0,
    lastCall: 0,
  };
  const service = Object.assign(Object.create(SurfaceService.prototype), {
    plugins: host.plugins,
    entries: new Map([[entry.id, entry]]),
    servicesBroker: new FrontendServiceBroker(),
    serviceNavigation: new WeakSet(),
  }) as SurfaceService;
  registerSurfaces(service);
  let epoch = 0;
  const transport = createFrontendServiceTransport(async (operation, input) =>
    ipc.handlers.get(`yomni.service.${operation}`)!(host.event, {
      ...(input as object),
      epoch,
    }).then(unwrapHostResult),
  );
  const handle = createFrontendServiceHandle(transport, "data");
  const events = handle.subscribe("changed");
  expect(await handle.call("snapshot", {})).toEqual({ revision: 1 });
  await expect(handle.call("conflict", {})).rejects.toMatchObject({
    name: "RemoteHostError",
    code: "CONFLICT",
    source: "example.data",
    retryable: true,
  });
  expect(await events.next()).toMatchObject({ value: { revision: 1 } });
  expect(host.plugins.frontendServiceHandle).toHaveBeenCalledWith(
    host.owner,
    "data",
    {
      projectId: "project",
      sessionId: "bound-session",
      signal: expect.any(AbortSignal),
    },
    undefined,
  );
  const value = { body: "large message ".repeat(20_000) };
  expect(await handle.call("echo", value)).toEqual(value);
  await expect(transport.call("reference", "anything", {})).rejects.toThrow(
    "data service",
  );
  const raw = ipc.handlers.get("yomni.service.open")!;
  expect(() =>
    raw(host.event, {
      alias: "data",
      method: "stream",
      kind: "stream",
      epoch,
      owner: "forged",
    }),
  ).toThrow();
  expect(() =>
    raw(
      { ...host.event, senderFrame: {} },
      { alias: "data", method: "stream", kind: "stream", epoch },
    ),
  ).toThrow("Top frame");
  const opened = await transport.open({
    alias: "data",
    method: "stream",
    kind: "stream",
  });
  expect(await transport.next(opened.id)).toMatchObject({ value: 1 });
  const foreign = Object.assign(new EventEmitter(), {
    id: 8,
    mainFrame: {},
    isDestroyed: () => false,
  });
  expect(() =>
    ipc.handlers.get("yomni.service.next")!(
      { sender: foreign, senderFrame: foreign.mainFrame },
      { id: opened.id, epoch },
    ),
  ).toThrow("unavailable");
  binding.suspend();
  expect(host.listeners.size).toBe(0);
  expect(host.returns()).toBe(1);
  binding.resume();
  epoch = binding.epoch;
  await expect(transport.next(opened.id)).rejects.toThrow("unavailable");
  const fresh = handle.stream("stream", {});
  expect(await fresh.next()).toMatchObject({ value: 2 });
  host.sender.emit(
    "did-start-navigation",
    {},
    "https://page.invalid",
    false,
    true,
  );
  expect(host.returns()).toBe(2);
  await expect(fresh.next()).rejects.toThrow("unavailable");
  await events.return?.();
});

function hostPanelWindow(id: number) {
  return Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
  });
}

it("keeps the admitted window when a native panel invokes a file command", async () => {
  const host = await fixture();
  const window = hostPanelWindow(12);
  ipc.windows.set(host.sender.id, window);
  const descriptors = host.plugins.uiList();
  Object.assign(host.plugins, {
    uiList: () =>
      descriptors.map((item) => ({ ...item, commands: ["yomni.files.open"] })),
    uiCommand: async () => {
      await Promise.resolve();
      return currentNativeWindow().id;
    },
  });
  registerPluginUiIpc(host.plugins as never, {} as never);
  const opened = await ipc.handlers.get("plugins:host-panel-open")!(
    host.event,
    {
      id: "example.page.view",
      projectId: "project",
      sessionId: "",
      locale: "en",
    },
  );
  const run = ipc.handlers.get("plugins:host-panel-call")!;
  const result = await run(host.event, {
    token: opened.token,
    operation: "yomni.command.execute",
    input: {
      id: "yomni.files.open",
      input: { path: "main.ts", preferOwningWorktree: true },
    },
  });
  expect(unwrapHostPanelReply(result)).toBe(window.id);
});

it("trusted panel services share the broker and revoke token channels on suspend, close and plugin removal", async () => {
  const host = await fixture();
  ipc.windows.set(host.sender.id, hostPanelWindow(host.sender.id));
  registerPluginUiIpc(host.plugins as never, {} as never);
  const opened = await ipc.handlers.get("plugins:host-panel-open")!(
    host.event,
    {
      id: "example.page.view",
      projectId: "project",
      sessionId: "",
      locale: "en",
    },
  );
  const call = async (operation: string, input?: unknown, event = host.event) =>
    unwrapHostPanelReply(
      await ipc.handlers.get("plugins:host-panel-call")!(event, {
        token: opened.token,
        operation,
        input,
      }),
    );
  const transport = createFrontendServiceTransport((operation, input) =>
    call(`services.${operation}`, input).then((value) =>
      unwrapHostResult(value as HostResult<unknown>),
    ),
  );
  const handle = createFrontendServiceHandle(transport, "data");
  const events = handle.subscribe("changed");
  expect(await handle.call("snapshot", {})).toEqual({ revision: 1 });
  await expect(handle.call("conflict", {})).rejects.toMatchObject({
    name: "RemoteHostError",
    code: "CONFLICT",
    source: "example.data",
    retryable: true,
  });
  expect(await events.next()).toMatchObject({ value: { revision: 1 } });
  const stream = handle.stream("stream", {});
  expect(await stream.next()).toMatchObject({ value: 1 });
  await stream.return?.();
  expect(host.returns()).toBe(1);
  await expect(
    call("services.call", {
      alias: "data",
      method: "echo",
      input: {},
      owner: "forged",
    }),
  ).rejects.toThrow();
  await expect(
    call("services.next", { id: "11111111-1111-4111-8111-111111111111" }, {
      ...host.event,
      sender: { ...host.sender, id: 9 },
    } as never),
  ).rejects.toThrow("closed");
  await call("suspend");
  expect(host.listeners.size).toBe(0);
  // A queued pull arriving after suspension is cancellation, not an IPC handler
  // failure. Iterator cleanup remains on the same broker path and is repeatable.
  await expect(events.next()).rejects.toMatchObject({ name: "AbortError" });
  const late = await ipc.handlers.get("plugins:host-panel-call")!(host.event, {
    token: opened.token,
    operation: "services.next",
    input: { id: "11111111-1111-4111-8111-111111111111" },
  });
  expect(late).toEqual({ status: "cancelled" });
  for (let index = 0; index < 2; index++)
    expect(
      unwrapHostResult(
        (await call("services.close", {
          id: "11111111-1111-4111-8111-111111111111",
        })) as HostResult<unknown>,
      ),
    ).toBeUndefined();
  await expect(
    call("services.close", { id: "11111111-1111-4111-8111-111111111111" }, {
      ...host.event,
      sender: { ...host.sender, id: 9 },
    } as never),
  ).rejects.toThrow("closed");
  await call("resume");
  const active = handle.subscribe("changed");
  await handle.call("snapshot", {});
  expect(host.listeners.size).toBe(1);
  expect(await active.next()).toMatchObject({ value: { revision: 1 } });
  await expect(handle.call("conflict", {})).rejects.toMatchObject({
    code: "CONFLICT",
    source: "example.data",
  });
  host.disable();
  expect(host.listeners.size).toBe(0);
  await expect(active.next()).rejects.toMatchObject({ name: "AbortError" });
  await call("close");
});

it("window, tool and trusted-panel slot calls retain their actual sender window through asynchronous service calls", async () => {
  const host = await fixture();
  const events = [
    host.event,
    (() => {
      const sender = Object.assign(new EventEmitter(), {
        id: 8,
        mainFrame: {},
        isDestroyed: () => false,
      });
      return { sender, senderFrame: sender.mainFrame };
    })(),
  ];
  for (const event of events)
    ipc.windows.set(event.sender.id, hostPanelWindow(event.sender.id + 100));
  // The transport seam delegates to the actual runtime service; no native UI is mocked inside that service.
  const slotCall = async () => {
    await Promise.resolve();
    return host.runtime
      .serviceHandle(host.owner, "data")
      .call("nativeWindow", {});
  };
  Object.assign(host.plugins, {
    slotOwner: () => host.owner,
    slotCall,
    toolSlotCall: slotCall,
  });
  const sessionId = "11111111-1111-4111-8111-111111111111";
  registerPluginUiIpc(
    host.plugins as never,
    {
      view: async () => ({
        request: {
          id: AGENT_TOOL_PRESENTATION_SLOTS[0]!.id,
          sessionId,
          locale: "en",
          toolCallId: "call",
          tool: { name: "example_tool", input: {} },
        },
        context: { sessionId, runId: "run" },
        readOnly: false,
      }),
    } as never,
  );
  const invoke = async (channel: string, ...args: unknown[]) => {
    const value = await ipc.handlers.get(channel)!(...args);
    return [
      "plugins:slot-call",
      "plugins:tool-slot-open",
      "plugins:tool-slot-call",
    ].includes(channel)
      ? unwrapHostResult(value as HostResult<unknown>)
      : value;
  };
  const tools = await Promise.all(
    events.map((event) =>
      invoke("plugins:tool-slot-open", event, {
        sessionId,
        callId: "call",
        phase: "approval",
        locale: "en",
      }),
    ),
  );
  const panels = await Promise.all(
    events.map((event) =>
      invoke("plugins:host-panel-open", event, {
        id: "example.page.view",
        sessionId: "",
        locale: "en",
      }),
    ),
  );
  const expected = events.map((event) => event.sender.id + 100);
  expect(
    await Promise.all(
      events.map((event) =>
        invoke("plugins:slot-call", event, {
          slot: "example.page.slot",
          locale: "en",
          request: {
            operation: "mount",
            slot: "example.page.slot",
            context: {},
          },
        }),
      ),
    ),
  ).toEqual(expected);
  expect(
    await Promise.all(
      events.map(async (event, index) =>
        unwrapToolSlotReply(
          await invoke("plugins:tool-slot-call", event, tools[index]!.token, {
            operation: "mount",
            slot: AGENT_TOOL_PRESENTATION_SLOTS[0]!.id,
            context: {},
          }),
        ),
      ),
    ),
  ).toEqual(expected);
  expect(
    await Promise.all(
      events.map(async (event, index) =>
        unwrapHostResult(
          unwrapHostPanelReply(
            await invoke("plugins:host-panel-call", event, {
              token: panels[index]!.token,
              operation: "slots",
              input: {
                operation: "mount",
                slot: "example.page.slot",
                context: {},
              },
            }),
          ) as HostResult<unknown>,
        ),
      ),
    ),
  ).toEqual(expected);
  for (const [index, event] of events.entries()) {
    await invoke("plugins:tool-slot-call", event, tools[index]!.token, {
      operation: "close",
    });
    await invoke("plugins:host-panel-call", event, {
      token: panels[index]!.token,
      operation: "close",
    });
  }
  expect(() => currentNativeWindow()).toThrow("application window");
});

it("guest slot IPC carries expected cancellation as data without changing business replies", async () => {
  const slotCall = vi.fn(async () => {
    throw new ServiceError("CANCELLED", "Slot disposed");
  });
  registerSurfaces({
    registerHostCommands() {},
    assertGuestActive() {},
    slotCall,
  } as unknown as SurfaceService);
  const frame = {};
  const event = { sender: { mainFrame: frame }, senderFrame: frame };
  const call = () =>
    ipc.handlers.get("yomni.frontend.slots")!(event, {
      request: {
        operation: "snapshot",
        mount: "11111111-1111-4111-8111-111111111111",
      },
      epoch: 0,
    });
  const result = await call();
  expect(result).toMatchObject({
    ok: false,
    error: { code: "CANCELLED", source: "plugin-service" },
  });
  expect(() => unwrapHostResult(result)).toThrow(
    expect.objectContaining({ code: "CANCELLED" }),
  );
  const value = { ok: false, status: "cancelled" };
  slotCall.mockResolvedValueOnce(value as never);
  expect(unwrapHostResult(await call())).toEqual(value);
  slotCall.mockRejectedValueOnce(new Error("Unexpected failure"));
  await expect(call()).rejects.toThrow("Unexpected failure");
});

it("settles late root-slot disposal after its owner is removed and keeps genuine faults rejected", async () => {
  const host = await fixture();
  const mount = "11111111-1111-4111-8111-111111111111";
  const slotCall = vi.fn(async (..._args: unknown[]) => ({ id: mount }));
  Object.assign(host.plugins, {
    slotOwner: () =>
      host.runtime.available(host.owner) ? host.owner : undefined,
    slotCall,
  });
  registerPluginUiIpc(host.plugins as never, {} as never);
  const slot = "example.page.slot";
  const invoke = (request: unknown) =>
    ipc.handlers.get("plugins:slot-call")!(host.event, {
      slot,
      locale: "en",
      request,
    });
  expect(
    unwrapHostResult(await invoke({ operation: "mount", slot, context: {} })),
  ).toEqual({ id: mount });
  const lifetime = (slotCall.mock.calls[0]![3] as { signal: AbortSignal })
    .signal;
  const failure = new Error("Unexpected slot failure");
  slotCall.mockRejectedValueOnce(failure);
  await expect(invoke({ operation: "snapshot", mount })).rejects.toBe(failure);
  await host.runtime.remove(host.owner);
  for (let attempt = 0; attempt < 2; ++attempt)
    expect(
      unwrapHostResult(await invoke({ operation: "dispose", mount })),
    ).toBeNull();
  expect(lifetime.aborted).toBe(true);
  expect(slotCall).toHaveBeenCalledTimes(2);
  expect(await invoke({ operation: "mount", slot, context: {} })).toMatchObject(
    {
      ok: false,
      error: { code: "UNAVAILABLE", source: "plugin-service" },
    },
  );
});

async function rootSlotFixture() {
  const host = await fixture();
  const slot = "example.page.slot";
  const register = () =>
    host.runtime.slots.register(
      host.owner,
      [],
      [
        {
          id: slot,
          version: 1,
          kind: { id: "yomni.ui.floating-widget", version: 1 },
        },
      ],
      [],
    );
  const removeSlot = register();
  const slotCall = vi.fn(
    (
      key: string,
      owner: string,
      input: PluginSlotRequest,
      context: ToolContext,
      request: PluginUiRequest,
    ) =>
      host.runtime.slotInstances.call(
        { key, owner, context, request },
        input,
        async () => "module",
      ),
  );
  Object.assign(host.plugins, {
    slotOwner: (id: string) => host.runtime.slots.owner(id),
    slotCall,
  });
  registerPluginUiIpc(host.plugins as never, {} as never);
  const invoke = async (request: PluginSlotRequest, sessionId?: string) =>
    unwrapHostResult(
      await ipc.handlers.get("plugins:slot-call")!(host.event, {
        slot,
        locale: "en",
        ...(sessionId ? { sessionId } : {}),
        request,
      }),
    );
  const mount = () =>
    invoke({ operation: "mount", slot, context: {} }) as Promise<{
      id: string;
    }>;
  return { host, slot, register, removeSlot, slotCall, invoke, mount };
}

it("reuses root-slot schemas while validating every request before dispatch", async () => {
  const f = await rootSlotFixture();
  const mounted = await f.mount();
  const strict = vi.spyOn(z.ZodObject.prototype, "strict");
  try {
    for (let attempt = 0; attempt < 25; ++attempt)
      expect(
        await f.invoke({ operation: "snapshot", mount: mounted.id }),
      ).toMatchObject({
        revision: 1,
      });
    expect(f.slotCall).toHaveBeenCalledTimes(26);
    const call = (raw: unknown) =>
      ipc.handlers.get("plugins:slot-call")!(f.host.event, raw);
    for (const raw of [
      {
        slot: f.slot,
        locale: "en",
        request: { operation: "snapshot", mount: mounted.id },
        extra: true,
      },
      {
        slot: f.slot,
        locale: "en",
        request: { operation: "snapshot", mount: "invalid" },
      },
      {
        slot: f.slot,
        locale: "en",
        request: { operation: "snapshot", mount: mounted.id, extra: true },
      },
    ])
      await expect(call(raw)).rejects.toThrow(z.ZodError);
    expect(f.slotCall).toHaveBeenCalledTimes(26);
    expect(strict.mock.calls.length).toBe(0);
  } finally {
    strict.mockRestore();
  }
});

it("keeps two conversation scopes of a named slot independently live in the same window", async () => {
  const f = await rootSlotFixture();
  const create = (session: string) =>
    f.invoke(
      { operation: "mount", slot: f.slot, context: {} },
      session,
    ) as Promise<{ id: string }>;
  const [first, second] = await Promise.all([
    create("first"),
    create("second"),
  ]);
  await expect(
    f.invoke({ operation: "snapshot", mount: first.id }, "second"),
  ).rejects.toThrow("Slot instance unavailable");
  await expect(
    f.invoke({ operation: "snapshot", mount: first.id }, "first"),
  ).resolves.toMatchObject({ diagnostics: [] });
  await f.invoke({ operation: "dispose", mount: first.id }, "first");
  await expect(
    f.invoke({ operation: "snapshot", mount: second.id }, "second"),
  ).resolves.toMatchObject({ diagnostics: [] });
  await f.invoke({ operation: "dispose", mount: second.id }, "second");
});

it("keeps another mount of the same root slot active when one mount is disposed", async () => {
  const f = await rootSlotFixture();
  const first = await f.mount();
  const second = await f.mount();
  const sourceSignal = f.slotCall.mock.calls[0]![3].signal;
  expect(f.slotCall.mock.calls[1]![3].signal).toBe(sourceSignal);
  await f.invoke({ operation: "dispose", mount: first.id });
  expect(sourceSignal.aborted).toBe(false);
  expect(
    await f.invoke({ operation: "snapshot", mount: second.id }),
  ).toMatchObject({ diagnostics: [] });
  await f.invoke({ operation: "dispose", mount: second.id });
  expect(sourceSignal.aborted).toBe(true);
  f.host.sender.emit(
    "did-start-navigation",
    {},
    "https://new-page",
    false,
    true,
  );
  expect(sourceSignal.aborted).toBe(true);
});

it("keeps a restored root source active when an old mount disposes again in the same scope", async () => {
  const f = await rootSlotFixture();
  const previous = await f.mount();
  const previousSignal = f.slotCall.mock.calls[0]![3].signal;
  const manifest = f.host.runtime
    .list()
    .find((entry) => entry.manifest.id === f.host.owner)!.manifest;
  f.removeSlot();
  await f.host.runtime.remove(f.host.owner);
  await f.invoke({ operation: "dispose", mount: previous.id });
  expect(previousSignal.aborted).toBe(true);
  f.host.runtime.add({
    manifest,
    load: async () => ({ activate: async () => {} }),
  });
  await f.host.runtime.reconcile(
    new Set(f.host.runtime.list().map((entry) => entry.manifest.id)),
  );
  f.register();
  const current = await f.mount();
  const currentSignal = f.slotCall.mock.calls.at(-1)![3].signal;
  expect(currentSignal).not.toBe(previousSignal);
  await f.invoke({ operation: "dispose", mount: previous.id });
  expect(currentSignal.aborted).toBe(false);
  expect(
    await f.invoke({ operation: "snapshot", mount: current.id }),
  ).toMatchObject({ diagnostics: [] });
  await f.invoke({ operation: "dispose", mount: current.id });
});

async function guestSlotFixture() {
  const host = await fixture();
  Object.assign(host.sender, {
    send: vi.fn(),
    executeJavaScript: vi.fn(async () => {}),
  });
  const parent = { isDestroyed: () => false };
  const binding = new PanelBinding();
  const entry = {
    id: "guest",
    owner: host.owner,
    projectId: "",
    slot: "yomni.ui.panel",
    request: { id: "example.page.view", sessionId: "" },
    parent,
    panelBinding: binding,
    view: { webContents: host.sender, setVisible: vi.fn() },
  };
  const directory = vi.fn(async (): Promise<string> => "/workspace");
  const slotCall = vi.fn(async () => ({ ok: false, status: "cancelled" }));
  Object.assign(host.plugins, {
    configurationDirectory: directory,
    canReadWorkspace: () => true,
    slotCall,
  });
  const service = Object.assign(Object.create(SurfaceService.prototype), {
    plugins: host.plugins,
    entries: new Map([[entry.id, entry]]),
    attachments: [],
    servicesBroker: new FrontendServiceBroker(),
    serviceNavigation: new WeakSet(),
  }) as SurfaceService;
  registerSurfaces(service);
  const call = () =>
    ipc.handlers.get("yomni.frontend.slots")!(host.event, {
      request: {
        operation: "snapshot",
        mount: "11111111-1111-4111-8111-111111111111",
      },
      epoch: binding.epoch,
    });
  return { host, parent, binding, service, entry, directory, slotCall, call };
}

it("settles a late guest slot request after an actual panel suspension without invoking its source", async () => {
  const f = await guestSlotFixture();
  f.service.suspendPanel(f.parent as never, f.entry.id);
  expect(await f.call()).toMatchObject({
    ok: false,
    error: { code: "CANCELLED", source: "plugin-service" },
  });
  expect(f.slotCall).not.toHaveBeenCalled();
  // Other guest handlers retain their existing direct rejection behavior.
  expect(() =>
    ipc.handlers.get("yomni.service.call")!(f.host.event, {}),
  ).toThrow(expect.objectContaining({ code: "CANCELLED" }));
  vi.spyOn(f.service, "assertGuestActive").mockImplementationOnce(() => {
    throw new Error("Unexpected guard failure");
  });
  await expect(f.call()).rejects.toThrow("Unexpected guard failure");
});

it("settles in-flight guest workspace resolution on suspension and preserves real lookup failures", async () => {
  const f = await guestSlotFixture();
  let finish!: (value: string) => void;
  f.directory.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const pending = f.call();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  f.service.suspendPanel(f.parent as never, f.entry.id);
  expect(await pending).toMatchObject({
    ok: false,
    error: { code: "CANCELLED", source: "plugin-service" },
  });
  expect(f.slotCall).not.toHaveBeenCalled();
  finish("old-directory");
  f.binding.resume();
  f.directory.mockRejectedValueOnce(new Error("Unexpected lookup failure"));
  await expect(f.call()).rejects.toThrow("Unexpected lookup failure");
  expect(unwrapHostResult(await f.call())).toEqual({
    ok: false,
    status: "cancelled",
  });
});

it("guest slots and service subscription, pull and return keep the guest's real parent window", async () => {
  const host = await fixture();
  const parent = { id: 41, isDestroyed: () => false };
  const binding = new PanelBinding();
  const entry = {
    id: "guest",
    owner: host.owner,
    projectId: "",
    slot: "yomni.ui.panel",
    request: { id: "example.page.view", sessionId: "" },
    parent,
    panelBinding: binding,
    view: { webContents: host.sender },
  };
  Object.assign(host.plugins, {
    configurationDirectory: async () => "/workspace",
    canReadWorkspace: () => true,
    slotCall: async () => {
      await Promise.resolve();
      return host.runtime
        .serviceHandle(host.owner, "data")
        .call("nativeWindow", {});
    },
  });
  const service = Object.assign(Object.create(SurfaceService.prototype), {
    plugins: host.plugins,
    entries: new Map([[entry.id, entry]]),
    servicesBroker: new FrontendServiceBroker(),
    serviceNavigation: new WeakSet(),
  }) as SurfaceService;
  expect(
    await service.slotCall(
      host.sender as never,
      { operation: "mount", slot: "example.page.slot", context: {} },
      0,
    ),
  ).toBe(parent.id);
  const event = await service.serviceOpen(
    host.sender as never,
    { alias: "data", method: "nativeChanged", kind: "subscription" },
    0,
  );
  expect(host.nativeOpened).toEqual([parent.id]);
  service.serviceClose(host.sender as never, event.id, 0);
  const stream = await service.serviceOpen(
    host.sender as never,
    { alias: "data", method: "nativeSequence", kind: "stream", input: {} },
    0,
  );
  expect(
    await service.serviceNext(host.sender as never, stream.id, 0),
  ).toMatchObject({ value: parent.id });
  service.serviceClose(host.sender as never, stream.id, 0);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(host.nativeClosed).toEqual([parent.id]);
  expect(() => currentNativeWindow()).toThrow("application window");
});
