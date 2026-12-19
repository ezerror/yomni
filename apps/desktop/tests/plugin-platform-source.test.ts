import { afterEach, expect, it, vi } from "vitest";
import {
  InteractionService,
  PluginRuntime,
  parsePluginManifest,
} from "@yomni/plugin-host";
import type {
  PluginContext,
  PluginStatus,
  PluginUiChange,
} from "@yomni/contracts";
import {
  PluginCatalogClient,
  PlatformPresentationClient,
  PLUGIN_CATALOG_CONTRACT,
  PLUGIN_CONFIGURATION_CONTRACT,
  PLUGIN_ASSETS_CONTRACT,
  PLUGIN_MANAGEMENT_CONTRACT,
  PLATFORM_INTERACTIONS_CONTRACT,
  PLATFORM_TASKS_CONTRACT,
  PLATFORM_TASKS_CATALOG_CONTRACT,
  PLUGIN_READ_PERMISSION,
  PLUGIN_MANAGE_PERMISSION,
  PLATFORM_PRESENTATION_READ_PERMISSION,
  PLATFORM_PRESENTATION_RESPOND_PERMISSION,
} from "@yomni/plugin-sdk/plugin-catalog";
import {
  pluginPlatformSource,
  PLUGIN_PLATFORM_OWNER,
  type PluginPlatformPorts,
} from "../src/main/platform/plugin-platform-source";
const runtimes: PluginRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
});
async function fixture() {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  runtimes.push(runtime);
  const manifest = parsePluginManifest({
    id: "example.package",
    name: "Example package",
    version: "1.0.0",
    apiVersion: 1,
    main: "embedded",
    permissions: [],
    declarations: {},
  });
  const status = { manifest, granted: false } as unknown as PluginStatus;
  const listeners = new Set<(change: PluginUiChange) => void>(),
    publicListeners = new Set<() => void>();
  const interactions = new InteractionService(() => {
    for (const listener of publicListeners) listener();
  });
  let revision = 0;
  let overrides: Record<string, string | boolean | number> = {};
  const setEnabled = vi.fn(async (_id: string, _enabled: boolean) => {});
  const uninstall = vi.fn(async () => {});
  const readFrontend = vi.fn(async () => ({
    mime: "text/javascript",
    body: new TextEncoder().encode("export const example=1;"),
  }));
  const providerCatalog = vi.fn(
    (_scope: { projectId?: string; sessionId?: string }) => [
      {
        id: "example.capability",
        version: 1,
        title: "Example",
        providers: [{ id: "example.provider", title: "Example provider" }],
      },
    ],
  );
  const selectProvider = vi.fn(async () => {}),
    revokeProviderApproval = vi.fn(async () => {}),
    fileAccessAdd = vi.fn(async () => {}),
    fileAccessRemove = vi.fn(async () => {});
  const ports = {
    providerCatalog,
    selectProvider,
    revokeProviderApproval,
    fileAccessAdd,
    fileAccessRemove,
    providerApprovals: () => [
      {
        id: "grant",
        source: "source",
        capability: "example.capability",
        provider: "example.provider",
        version: 1,
        createdAt: "",
      },
    ],
    fileAccessList: () => [
      { id: "directory", path: "C:/selected", write: false },
    ],
    presentationCatalog: vi.fn((_projectId?: string) => ({
      plugins: [{ manifest: { id: manifest.id, name: manifest.name }, toolDefinitions: [] }],
      ui: [],
    })),
    readCatalog: vi.fn(async () => ({ plugins: [status], errors: [] })),
    developmentCatalog: vi.fn((projectId: string) => ({
      services: runtime.services.describe(projectId),
      slots: runtime.slots.describe(),
      kinds: runtime.slots.kinds.describe(),
      permissions: runtime.permissions.describe(),
      commands: runtime.commands.describe(projectId),
      plugins: [],
    })),
    list: () => ({ plugins: [status], errors: [] }),
    onUiChanged: (listener: (event: PluginUiChange) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    uiList: () => [],
    settingsList: () => [],
    commandList: () => [],
    composerList: () => [],
    translations: () => [],
    config: {
      fresh: async () => ({
        revision,
        values: { ...overrides },
        overrides: { ...overrides },
        inherited: {},
        sources: {},
      }),
    },
    updateConfig: async (input: {
      revision: number;
      overrides: typeof overrides;
    }) => {
      if (input.revision !== revision) throw new Error("Configuration changed");
      overrides = { ...input.overrides };
      revision++;
      for (const listener of listeners) listener({});
    },
    frontend: () => ({ entry: "index.js", read: readFrontend }),
    hostRenderer: async () => "export const renderer=1;",
    hostRendererAsset: readFrontend,
    themeBackground: async () => null,
    hostInjection: async () => ({}),
    setEnabled,
    importDirectory: async () => {},
    uninstall,
    reimportChangedId: async () => "example.package",
    taskSnapshots: () => runtime.tasks.list(),
    taskResult: (id: string) => runtime.tasks.result(id),
    cancelTask: (id: string) => runtime.tasks.cancel(id),
    dismissTask: (id: string) => runtime.tasks.dismiss(id),
  } as unknown as PluginPlatformPorts["plugins"];
  const source = pluginPlatformSource({
    plugins: ports,
    pickDirectory: async () => "C:/selected",
    publicUi: {
      list: () => interactions.list(),
      respond: (id, value) => interactions.respond(id, value),
      action: async () => {},
      subscribe: (listener) => {
        publicListeners.add(listener);
        return () => publicListeners.delete(listener);
      },
    },
    subscribeTasks: (listener) => runtime.tasks.subscribe(listener),
  });
  parsePluginManifest(source.manifest);
  runtime.add(source);
  let context!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.consumer",
      name: "Consumer",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [
        PLUGIN_READ_PERMISSION,
        PLUGIN_MANAGE_PERMISSION,
        PLATFORM_PRESENTATION_READ_PERMISSION,
        PLATFORM_PRESENTATION_RESPOND_PERMISSION,
      ],
      declarations: {},
      consumes: Object.fromEntries(
        Object.entries({
          catalog: PLUGIN_CATALOG_CONTRACT,
          configuration: PLUGIN_CONFIGURATION_CONTRACT,
          management: PLUGIN_MANAGEMENT_CONTRACT,
          assets: PLUGIN_ASSETS_CONTRACT,
          interactions: PLATFORM_INTERACTIONS_CONTRACT,
          tasks: PLATFORM_TASKS_CONTRACT,
          taskCatalog: PLATFORM_TASKS_CATALOG_CONTRACT,
        }).map(([alias, contract]) => [alias, { ...contract, autoBind: true }]),
      ),
    }),
    load: async () => ({
      activate: async (host) => {
        context = host;
      },
    }),
  });
  await runtime.reconcile(new Set([PLUGIN_PLATFORM_OWNER, "example.consumer"]));
  expect(
    runtime.list().map((item) => [item.manifest.id, item.state, item.error]),
  ).toEqual([
    [PLUGIN_PLATFORM_OWNER, "active", undefined],
    ["example.consumer", "active", undefined],
  ]);
  const client = new PluginCatalogClient({
    catalog: context.services!.catalog!,
    configuration: context.services!.configuration!,
    management: context.services!.management!,
    assets: context.services!.assets!,
  });
  const presentation = new PlatformPresentationClient({
    interactions: context.services!.interactions!,
    tasks: context.services!.tasks!,
  });
  return {
    runtime,
    ports,
    status,
    client,
    presentation,
    taskCatalog: context.services!.taskCatalog!,
    listeners,
    publicListeners,
    interactions,
    setEnabled,
    uninstall,
    providerCatalog,
    selectProvider,
    revokeProviderApproval,
    fileAccessAdd,
    fileAccessRemove,
  };
}
it("limits run task lookups to the exact session and project", async () => {
  const f = await fixture();
  const signal = new AbortController().signal;
  const start = (scope: "session" | "project", binding: { projectId?: string; sessionId?: string; runId?: string }) =>
    f.runtime.startTask({
      owner: "example.consumer",
      title: "task",
      scope,
      binding,
      signal,
      run: async () => {},
    });
  const matching = { projectId: "project-a", sessionId: "session-a", runId: "run-a" };
  const id = start("session", matching);
  start("session", { ...matching, sessionId: "another" });
  start("session", { ...matching, projectId: "project-b" });
  start("session", { ...matching, runId: "run-b" });
  start("project", matching);
  await f.runtime.tasks.result(id);
  const tasks = await f.taskCatalog.call("listForRun", { runId: "run-a" }, {
    projectId: "project-a", sessionId: "session-a",
  });
  expect(tasks).toEqual([{ id, status: "succeeded" }]);
  await expect(f.taskCatalog.call("listForRun", { runId: "run-a" }, {
    projectId: "project-a",
  })).rejects.toThrow("Choose a conversation");
});
it("carries the optional data choice through the ordinary management service", async () => {
  const f = await fixture();
  await f.client.remove({ id: "example.package" });
  await f.client.remove({ id: "example.package", clearData: true });
  expect(f.uninstall.mock.calls).toEqual([
    ["example.package", { clearData: false }],
    ["example.package", { clearData: true }],
  ]);
});

it("exposes live metadata through the normal scoped read-only catalog service", async () => {
  const f = await fixture();
  const scoped = f.client.withScope({ projectId: "project-a" });
  const catalog = await scoped.development();
  expect(f.ports.developmentCatalog).toHaveBeenCalledWith("project-a");
  expect(
    catalog.services.find(
      (service) => service.contract === PLUGIN_CATALOG_CONTRACT.contract,
    ),
  ).toMatchObject({
    methods: { development: { requiredPermissions: [PLUGIN_READ_PERMISSION] } },
    events: { changed: { requiredPermissions: [PLUGIN_READ_PERMISSION] } },
  });
  expect(
    catalog.kinds.some((kind) => kind.definition.id === "yomni.ui.panel"),
  ).toBe(true);
  expect(f.setEnabled).not.toHaveBeenCalled();
});

it("reviews bundle member authority even when the bundle itself is already granted, and rejects stale member tickets", async () => {
  const f = await fixture();
  const root = {
    ...f.status,
    granted: true,
    manifest: parsePluginManifest({
      id: "example.package",
      name: "Package",
      version: "1.0.0",
      apiVersion: 1,
      bundle: { members: [{ id: "example.member", version: "1.0.0" }] },
    }),
  };
  const member = {
    ...f.status,
    granted: false,
    manifest: parsePluginManifest({
      id: "example.member",
      name: "Member",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: [],
    }),
  };
  f.ports.list = () => ({
    plugins: [root, member],
    errors: [],
    configurationDiagnostics: [],
  });
  f.ports.enableManifests = () => [member.manifest, root.manifest];
  const first = await f.client.prepareEnable({
    id: "example.package",
    enabled: true,
  });
  expect(first.reviewRequired).toBe(true);
  expect(first.members?.map((item) => item.id)).toContain("example.member");
  await expect(
    f.client.setEnabled({ id: "example.package", enabled: true }),
  ).rejects.toThrow();
  member.manifest = { ...member.manifest, permissions: ["yomni.fs.read"] };
  await expect(
    f.client.setEnabled({
      id: "example.package",
      enabled: true,
      token: first.token,
    }),
  ).rejects.toThrow();
  const second = await f.client.prepareEnable({
    id: "example.package",
    enabled: true,
  });
  await f.client.setEnabled({
    id: "example.package",
    enabled: true,
    token: second.token,
  });
  expect(f.setEnabled).toHaveBeenCalledTimes(1);
});
it("selects only the requested catalog entries and preserves disabled owners", async () => {
  const f = await fixture();
  f.runtime.add({
    manifest: {
      ...f.status.manifest,
      theme: { components: { radius: 4, borderWidth: 1, surface: "flat" } },
    },
    load: async () => ({ activate: async () => {} }),
  });
  const id = f.status.manifest.id;
  const found = f.runtime.list().filter((entry) => entry.manifest.id === id);
  expect(found).toHaveLength(1);
  expect(f.runtime.available(id)).toBe(false);
  expect(f.runtime.list({ declares: "theme" })).toEqual(found);
  expect(f.runtime.list({ id })).toEqual(found);
  expect(f.runtime.list({ id: "unknown" })).toEqual([]);
  const scoped = f.client.withScope({ projectId: "alpha", sessionId: "thread" });
  await expect(scoped.select({ id })).resolves.toEqual({ plugins: [f.status] });
  expect(f.ports.readCatalog).toHaveBeenCalledWith("alpha", "thread", false, { id });
  await expect(scoped.select({ declares: "theme" })).resolves.toMatchObject({ plugins: [f.status] });
  await expect(scoped.select({ id, declares: "theme" })).rejects.toBeTruthy();
  expect(f.ports.readCatalog).toHaveBeenCalledTimes(2);
});

it("scopes the presentation directory through the ordinary read service", async () => {
  const f = await fixture();
  const client = f.client.withScope({ projectId: "alpha" });
  const snapshot = await client.presentation();
  expect(f.ports.presentationCatalog).toHaveBeenCalledWith("alpha");
  expect(snapshot.plugins[0]?.manifest).toEqual({ id: "example.package", name: "Example package" });
});

it("projects old catalogs only on METHOD and preserves permission and cancellation errors", async () => {
  const scope = { projectId: "alpha", sessionId: "thread" };
  let code = "METHOD";
  const call = vi.fn(async (method: string) => {
    if (method === "presentation" || method === "select") throw Object.assign(new Error(code), { code });
    if (method === "list") return { plugins: [{
      manifest: { id: "example", name: "Example", permissions: ["extra"], locales: { zh: { name: "示例" } } },
      toolDefinitions: [{ id: "example.one" }],
    }] };
    if (method === "slotCatalog") return { contributions: [{ owner: "example", content: { descriptor: { id: "example.page" } } }] };
    throw new Error(method);
  });
  const client = new PluginCatalogClient({ catalog: { call } as unknown as import("@yomni/contracts/plugin").ServiceHandle }).withScope(scope);
  await expect(client.presentation()).resolves.toEqual({
    plugins: [{
      manifest: { id: "example", name: "Example", locales: { zh: { name: "示例" } } },
      toolDefinitions: [{ id: "example.one" }],
    }],
    ui: [{ id: "example.page", owner: "example" }],
  });
  await expect(client.select({ id: "example" })).resolves.toMatchObject({
    plugins: [{ manifest: { id: "example" } }],
  });
  await expect(client.select({ declares: "theme" })).resolves.toEqual({ plugins: [] });
  expect(call).toHaveBeenCalledWith("list", {}, scope);
  expect(call).toHaveBeenCalledWith("slotCatalog", expect.any(Object), scope);
  for (code of ["PERMISSION", "CANCELLED"]) {
    call.mockClear();
    await expect(client.select({ id: "example" })).rejects.toMatchObject({ code });
    expect(call).toHaveBeenCalledOnce();
    call.mockClear();
    await expect(client.presentation()).rejects.toMatchObject({ code });
    expect(call).toHaveBeenCalledOnce();
  }
});

it("reads catalog and module DTOs and observes configuration changes through ordinary handles", async () => {
  const f = await fixture();
  expect((await f.client.list()).plugins[0]?.manifest.id).toBe(
    "example.package",
  );
  const changes = f.client.changes(),
    changed = changes.next();
  const config = await f.client.config({ id: "example.package" });
  await f.client.saveConfig({
    id: "example.package",
    revision: config.revision,
    overrides: { mode: "compact" },
  });
  expect((await changed).done).toBe(false);
  expect((await f.client.config({ id: "example.package" })).values).toEqual({
    mode: "compact",
  });
  expect(
    await f.client.frontendModule({
      owner: "example.package",
      frontend: "main",
    }),
  ).toEqual({ owner: "example.package", frontend: "main", entry: "index.js" });
  const asset = await f.client.frontendAsset({
    owner: "example.package",
    frontend: "main",
    path: "index.js",
  });
  expect(asset.body).toBeInstanceOf(Uint8Array);
  expect(new TextDecoder().decode(asset.body)).toContain("example=1");
  await changes.return?.();
  expect(f.listeners.size).toBe(0);
});
it("uses the existing reviewed enable workflow over declared management handles", async () => {
  const f = await fixture(),
    confirmation = await f.client.prepareEnable({
      id: "example.package",
      enabled: true,
    });
  expect(confirmation.manifest.id).toBe("example.package");
  await f.client.setEnabled({
    id: "example.package",
    enabled: true,
    token: confirmation.token,
  });
  expect(f.setEnabled).toHaveBeenCalledWith(
    "example.package",
    true,
    undefined,
    expect.any(AbortSignal),
  );
  await f.client.setEnabled({ id: "example.package", enabled: false });
  expect(f.setEnabled).toHaveBeenLastCalledWith(
    "example.package",
    false,
    undefined,
    expect.any(AbortSignal),
  );
});
it("presents existing dialogs and the real TaskService lifecycle", async () => {
  const f = await fixture(),
    changes = f.presentation.changes(),
    changed = changes.next(),
    controller = new AbortController();
  const answer = f.interactions.dialog(
    {
      id: "source",
      owner: "example.source",
      label: "Example",
      signal: controller.signal,
      visible: () => true,
    },
    "confirm",
    { title: "Continue?" },
  );
  await changed;
  const [dialog] = await f.presentation.list();
  expect(dialog?.title).toBe("Continue?");
  await f.presentation.respond({ id: dialog!.id, value: true });
  expect(await answer).toBe(true);
  const taskChanges = f.presentation.taskChanges(),
    taskChanged = taskChanges.next();
  const id = f.runtime.tasks.start({
    owner: "example.source",
    title: "Download model",
    scope: "plugin",
    binding: {},
    signal: controller.signal,
    run: async () => ({ bytes: 4 }),
  });
  await taskChanged;
  expect((await f.presentation.tasks())[0]?.id).toBe(id);
  expect(await f.presentation.taskResult({ id })).toEqual({ bytes: 4 });
  await f.presentation.dismissTask({ id });
  expect(await f.presentation.tasks()).toEqual([]);
  await changes.return?.();
  await taskChanges.return?.();
  expect(f.publicListeners.size).toBe(0);
});

it("keeps provider preferences and file grants scoped without inventing a run", async () => {
  const f = await fixture(),
    client = f.client.withScope({ projectId: "project", sessionId: "session" });
  expect((await client.defaultProviders())[0]?.id).toBe("example.capability");
  const scope = f.providerCatalog.mock.calls[0]![0] as unknown as Record<
    string,
    unknown
  >;
  expect(scope).toMatchObject({ projectId: "project", sessionId: "session" });
  expect(scope).not.toHaveProperty("runId");
  await client.setDefaultProvider({
    capability: "example.capability",
    version: 1,
    provider: "example.provider",
  });
  expect(f.selectProvider).toHaveBeenCalledWith(
    "example.capability",
    1,
    "example.provider",
    expect.objectContaining({ projectId: "project", sessionId: "session" }),
  );
  expect((await client.providerApprovals())[0]?.id).toBe("grant");
  await client.revokeProviderApproval({ id: "grant" });
  expect(f.revokeProviderApproval).toHaveBeenCalledWith("grant", "project");
  expect(
    (await client.fileAccessList({ owner: "example.package" }))[0]?.id,
  ).toBe("directory");
  await client.chooseFileAccess({ owner: "example.package", write: false });
  expect(f.fileAccessAdd).toHaveBeenCalledWith(
    "example.package",
    "project",
    "C:/selected",
    false,
  );
  await client.removeFileAccess({ owner: "example.package", id: "directory" });
  expect(f.fileAccessRemove).toHaveBeenCalledWith(
    "example.package",
    "directory",
  );
});
