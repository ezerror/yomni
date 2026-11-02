import { unwrapHostResult, type HostResult } from "@anypal/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
}));
vi.mock("electron", () => ({
  app: { on: vi.fn() },
  BrowserWindow: { fromWebContents: () => ({}), getAllWindows: () => [] },
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => any) =>
      ipc.handlers.set(name, handler),
    on() {},
  },
}));
import { FrontendServiceBroker, PluginRuntime } from "@anypal/plugin-host";
import { registerSurfaces } from "../src/main/plugin-surfaces/register-surfaces";
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { PanelBinding } from "../src/main/plugin-surfaces/panel-binding";
import { registerPluginUiIpc } from "../src/main/ipc/register-plugin-ui-ipc";
import { unwrapHostPanelReply } from "../src/shared/host-panel-transport";
import {
  createFrontendServiceHandle,
  createFrontendServiceTransport,
} from "../../../packages/plugin-sdk/src/frontend-services";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  ipc.handlers.clear();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function fixture() {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  cleanups.push(() => runtime.close());
  const listeners = new Set<(value: unknown) => void>();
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
              slot: "pal.ui.workbench",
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
    pulls: () => pulls,
    returns: () => returns,
    disable: () => {
      enabled = false;
      for (const listener of changed) listener({ owner });
    },
  };
}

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
    ipc.handlers.get(`pal.service.${operation}`)!(host.event, {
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
  const raw = ipc.handlers.get("pal.service.open")!;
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
    ipc.handlers.get("pal.service.next")!(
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

it("trusted panel services share the broker and revoke token channels on suspend, close and plugin removal", async () => {
  const host = await fixture();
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
  await call("resume");
  await expect(events.next()).rejects.toThrow("unavailable");
  const active = handle.subscribe("changed");
  await handle.call("snapshot", {});
  expect(host.listeners.size).toBe(1);
  host.disable();
  expect(host.listeners.size).toBe(0);
  await expect(active.next()).rejects.toThrow("closed");
  await call("close");
});
