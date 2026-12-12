import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PluginCommandContribution,
  PluginPermission,
  ToolContext,
} from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { ProviderRegistry } from "../../../packages/plugin-host/src/provider-registry";
import { DefaultProviderStore } from "../src/main/plugins/providers/default-provider-store";
import {
  filePanelNavigation,
  registerFileNavigation,
} from "../src/main/plugins/navigation/file-navigation-service";
import { FILE_OPEN_CAPABILITY, localizeMetadata } from "@yomni/contracts";
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { currentNativeWindow, withNativeWindow } from "../src/main/platform/native-window-context";

vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "yomni-providers-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
const context = (): ToolContext => ({
  projectId: "project",
  sessionId: "session",
  workspacePath: join(directory, "workspace"),
  runId: "ui",
  signal: new AbortController().signal,
});
const request = { id: "caller.panel", sessionId: "session", locale: "en" };

describe("revealing an owned panel in another conversation", () => {
  const source = { projectId: "project" };
  const targetId = "target-session";
  const panel = { id: "caller.panel", owner: "caller", slot: "yomni.ui.panel" };
  const resource = JSON.stringify({ instanceKey: "original-pane" });

  it("concurrent registered commands retain the window that issued each request throughout async dispatch", async () => {
    const host: SurfaceService = Object.create(SurfaceService.prototype);
    const windows = [1, 2].map(id => ({id, isDestroyed: () => false}));
    const entries = windows.map(parent => ({
      id: String(parent.id), projectId: "project", owner: "scheduler", request,
      parent, view: { webContents: {} },
    }));
    Object.assign(host, {
      entries: new Map(entries.map(entry => [entry.id, entry])),
      plugins: {
        uiList: () => [],
        publicSource: (_owner: string, _context: unknown, request: unknown, window: unknown) => ({request, window}),
        sourceCommand: async () => {
          await new Promise(resolve => setImmediate(resolve));
          return currentNativeWindow().id;
        },
      },
    });
    expect(await Promise.all(entries.map(entry => host.executeRegisteredHostCommand(
      entry.view.webContents as never, "registered.command", {}, 0,
    )))).toEqual([1, 2]);
    await expect(host.executeRegisteredHostCommand({} as never, "registered.command", {}, 0)).rejects.toThrow();
    expect(() => currentNativeWindow()).toThrow();
  });

  function prepare(
    target: typeof source & { deletedAt?: string; archived?: boolean } = source,
    targetPath?: string,
    descriptor: typeof panel & { scope?: string } = panel,
  ) {
    const origin = context();
    const view = vi.fn();
    const window = { isDestroyed: () => false, webContents: { send: view, isDestroyed: () => false } };
    const host: SurfaceService = Object.create(SurfaceService.prototype);
    Object.assign(host, {
      conversations: {
        get: async (id: string) => id === origin.sessionId ? source : target,
      },
      scopeResolver: {
        context: async (scope: { sessionId: string }) => ({
          path: scope.sessionId === targetId && targetPath ? targetPath : origin.workspacePath,
        }),
      },
      plugins: {
        uiList: vi.fn(() => [descriptor]),
      },
    });
    const reveal = (assertAvailable?: () => void) => withNativeWindow(window as never, () =>
      host.revealPluginPanel("caller", origin, panel.id, resource, {
        sessionId: targetId,
        ...(assertAvailable ? { assertAvailable } : {}),
      }),
    );
    return { reveal, view, host, origin, window };
  }

  it("sends the existing panel resource and target conversation to the issuing window", async () => {
    const { reveal, view } = prepare();
    const check = vi.fn();
    await reveal(check);
    expect(check).toHaveBeenCalledOnce();
    expect(view).toHaveBeenCalledExactlyOnceWith("surfaces:open-conversation", {
      projectId: source.projectId,
      sessionId: targetId,
      panel: { id: panel.id, resource },
    });
  });

  it("rejects an unavailable conversation, workspace, panel owner or resource", async () => {
    for (const { reveal, view } of [
      prepare({ projectId: "another-project" }),
      prepare({ ...source, archived: true }),
      prepare({ ...source, deletedAt: "deleted" }),
      prepare(source, "other-worktree"),
      prepare(source, undefined, { ...panel, owner: "another-plugin" }),
      prepare(source, undefined, { ...panel, scope: "project" }),
    ]) {
      await expect(reveal()).rejects.toThrow();
      expect(view).not.toHaveBeenCalled();
    }
    const { reveal, view } = prepare();
    await expect(reveal(() => { throw new Error("Closed resource"); })).rejects.toThrow("Closed resource");
    expect(view).not.toHaveBeenCalled();
  });

  it("opens an owned worker in its own worktree only from the issuing scheduler conversation", async () => {
    const target = { ...source, workspaceBinding: { path: "worktree" }, scheduledSource: {
      owner: "scheduler", projectId: "project", originSessionId: "session", taskId: "attempt", workbenchId: "team",
    }};
    const { host, view, window, origin } = prepare(target, "worktree");
    Object.assign(host, {entries: new Map([["screen", {
      parent: window, owner: "scheduler", projectId: "project", request: {id: "scheduler.panel", sessionId: "session"},
    }]])});
    const issue = {caller: "scheduler", surface: "scheduler.panel", taskId: "attempt", workbenchId: "team"};
    const open = (request = issue) => withNativeWindow(window as never, () =>
      host.revealPluginPanel("caller", origin, panel.id, resource, {sessionId: targetId}, request));
    await open();
    for (const field of ["caller", "surface", "taskId", "workbenchId"] as const)
      await expect(open({...issue, [field]: "other"})).rejects.toThrow();
    target.scheduledSource.originSessionId = "unrelated";
    await expect(open()).rejects.toThrow();
    expect(view).toHaveBeenCalledExactlyOnceWith("surfaces:open-conversation", {
      projectId: "project", sessionId: targetId, panel: {id: panel.id, resource},
    });
  });
});

const definition = {
  id: "example.preview",
  version: 1,
  title: "Document preview",
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
};
const refs = [{ id: definition.id, version: 1 }];
async function fixture(admitFileNavigation = false) {
  const enabled = new Set(["example", "caller", "one", "two"]);
  const grants = new Map<string, readonly PluginPermission[]>(
    ["caller", "one", "two"].map((owner) => [owner, ["yomni.fs.read"]]),
  );
  const consumed = new Set(["caller", "one"]);
  const commands = new CommandRegistry(
    (owner) => enabled.has(owner),
    (owner) => grants.get(owner) ?? [],
    undefined,
    (owner, id) =>
      id.startsWith(owner + ".") ||
      (admitFileNavigation && owner === "caller" && id === "yomni.files.open"),
  );
  const providers = new ProviderRegistry(
    commands,
    (owner) => enabled.has(owner),
    (owner, id, version) =>
      consumed.has(owner) && id === definition.id && version === 1,
  );
  const defaults = new DefaultProviderStore(join(directory, "defaults.json"));
  await defaults.initialize();
  const choose = vi.fn(
    async (
      _definition: unknown,
      _providers: unknown,
      _signal: AbortSignal,
    ): Promise<{ id: string; remember: boolean } | undefined> => undefined,
  );
  const approve = vi.fn(
    async (request: import("@yomni/plugin-host").ProviderDelegationRequest) => {
      const granted = JSON.stringify([...grants]);
      return {
        signal: request.context.signal,
        active: () =>
          request.active() && JSON.stringify([...grants]) === granted,
        release() {},
      };
    },
  );
  providers.configure({
    get: (id, version) => defaults.get(id, version),
    set: (id, version, value) => defaults.set(id, version, value),
    choose,
    changed: () => {},
    approve,
  });
  providers.register("example", [definition], [], new AbortController().signal);
  const add = (
    owner: string,
    run: NonNullable<PluginCommandContribution["run"]> = async (input) => input,
    permissions: readonly PluginPermission[] = [],
  ) => {
    commands.register(
      owner,
      [
        {
          id: `${owner}.open`,
          title: "Open",
          visibility: "public",
          readOnly: false,
          requiredPermissions: permissions,
          inputSchema: definition.inputSchema,
          run,
        },
      ],
      new AbortController().signal,
    );
    return providers.register(
      owner,
      [],
      [
        {
          id: `${owner}.provider`,
          capability: definition.id,
          version: 1,
          title: owner,
          command: `${owner}.open`,
        },
      ],
      new AbortController().signal,
    );
  };
  const run = (input: unknown = { path: "file.md" }, scope = context()) =>
    providers.execute("caller", definition.id, 1, input, scope, request, refs);
  const available = () =>
    providers.isAvailable("caller", definition.id, 1, context(), request, refs);
  return {
    commands,
    providers,
    defaults,
    choose,
    approve,
    enabled,
    grants,
    consumed,
    add,
    run,
    available,
  };
}
describe("generic capability providers", () => {
  it("preserves capability translations in isolated provider catalog snapshots", async () => {
    const f = await fixture();
    const translated = {
      ...definition,
      id: "example.translated",
      locales: {
        zh: { title: "文档预览" },
        "zh-CN": { title: "预览文档" },
      },
    };
    f.providers.register(
      "example",
      [translated],
      [],
      new AbortController().signal,
    );
    const catalog = f.providers.catalog(context());
    const item = catalog.find((entry) => entry.id === translated.id)!;
    expect(localizeMetadata(structuredClone(item), "zh-CN").title).toBe(
      "预览文档",
    );
    expect(localizeMetadata(item, "zh-TW").title).toBe("文档预览");
    expect(localizeMetadata(item, "en").title).toBe("Document preview");
    expect(localizeMetadata(item, "fr").title).toBe("Document preview");
    expect(localizeMetadata(catalog[0]!, "zh-CN").title).toBe(
      "Document preview",
    );

    Object.assign(item.locales!["zh-CN"]!, { title: "Changed snapshot" });
    expect(
      f.providers.catalog(context()).find((entry) => entry.id === translated.id)
        ?.locales,
    ).toEqual(translated.locales);
  });

  it("routes a plugin-defined capability through commands and validates the shared contract", async () => {
    const f = await fixture();
    const called = vi.fn(async (input) => input);
    f.add("one", called);
    expect(f.available()).toBe(true);
    expect(called).not.toHaveBeenCalled();
    expect(await f.run()).toEqual({ path: "file.md" });
    expect(f.approve.mock.calls[0]?.[0].promptForConsent).toBe(true);
    await expect(f.run({ bad: true })).rejects.toThrow(
      "Invalid capability input",
    );
    expect(called).toHaveBeenCalledTimes(1);
    expect(
      f.providers.isAvailable("caller", definition.id, 2, context(), request, [
        { id: definition.id, version: 2 },
      ]),
    ).toBe(false);
    expect(() =>
      f.providers.register(
        "example",
        [definition],
        [],
        new AbortController().signal,
      ),
    ).toThrow("Duplicate");
  });
  it("persists a selected implementation and never silently replaces a missing default", async () => {
    const f = await fixture();
    f.add("one");
    f.add("two");
    expect(await f.run()).toBeUndefined();
    f.choose.mockResolvedValue({ id: "two.provider", remember: true });
    await f.run();
    expect(f.defaults.get(definition.id, 1)).toBe("two.provider");
    f.enabled.delete("two");
    f.choose.mockResolvedValue(undefined);
    expect(await f.run()).toBeUndefined();
    expect(f.providers.catalog(context())[0]).toMatchObject({
      selected: "two.provider",
      providers: [{ id: "one.provider" }],
    });
    await f.providers.select(definition.id, 1, "one.provider", context());
    const reopened = new DefaultProviderStore(join(directory, "defaults.json"));
    await reopened.initialize();
    expect(reopened.get(definition.id, 1)).toBe("one.provider");
  });
  it("enforces consumer declarations, both parties' permissions and UI capability admission", async () => {
    const f = await fixture();
    const called = vi.fn(async () => null);
    f.add("one", called, ["yomni.fs.read"]);
    expect(f.available()).toBe(true);
    f.grants.set("caller", []);
    expect(f.available()).toBe(true); // Explicit provider approval can delegate the operation.
    f.grants.set("caller", ["yomni.fs.read"]);
    f.grants.set("one", []);
    expect(f.available()).toBe(false);
    f.grants.set("one", ["yomni.fs.read"]);
    f.consumed.clear();
    expect(f.available()).toBe(false);
    f.consumed.add("caller");
    await expect(
      f.providers.execute(
        "caller",
        definition.id,
        1,
        { path: "x" },
        context(),
        request,
        [],
      ),
    ).rejects.toThrow("Capability unavailable");
    await expect(
      f.commands.executeBound(
        "caller",
        "one.open",
        { path: "x" },
        context(),
        request,
        ["one.open"],
      ),
    ).rejects.toThrow("Command unavailable");
    expect(called).not.toHaveBeenCalled();
  });
  it("rejects old results after provider disposal/re-registration and after permission revocation", async () => {
    const f = await fixture();
    let finish!: (value: unknown) => void;
    const called = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const dispose = f.add("one", called, ["yomni.fs.read"]);
    const pending = f.run();
    const failure = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(called).toHaveBeenCalled());
    dispose();
    f.providers.register(
      "one",
      [],
      [
        {
          id: "one.provider",
          capability: definition.id,
          version: 1,
          title: "new",
          command: "one.open",
        },
      ],
      new AbortController().signal,
    );
    finish("old");
    await failure;
    const next = f.run();
    const revoked = expect(next).rejects.toThrow();
    await vi.waitFor(() => expect(called).toHaveBeenCalledTimes(2));
    f.grants.set("caller", []);
    finish("revoked");
    await revoked;
  });
  it("inherits read-only and permission budgets from the outer command", async () => {
    const f = await fixture();
    const called = vi.fn(async () => null);
    f.add("one", called);
    f.commands.register(
      "caller",
      [
        {
          id: "caller.readonly",
          title: "Read-only",
          readOnly: true,
          requiredPermissions: [],
          inputSchema: { type: "object" },
          run: (_, execution) =>
            f.providers.execute(
              "caller",
              definition.id,
              1,
              { path: "x" },
              execution.context,
              execution.request,
              refs,
            ),
        },
      ],
      new AbortController().signal,
    );
    await expect(
      f.commands.executeBound(
        "caller",
        "caller.readonly",
        {},
        context(),
        request,
        ["caller.readonly"],
      ),
    ).rejects.toThrow("Provider unavailable");
    expect(called).not.toHaveBeenCalled();
  });
  it("cancels a source while choosing and rejects a provider removed during selection", async () => {
    const f = await fixture();
    const dispose = f.add("one");
    f.add("two");
    const controller = new AbortController();
    f.choose.mockImplementation(async () => {
      controller.abort();
      return { id: "one.provider", remember: false };
    });
    await expect(
      f.run({ path: "x" }, { ...context(), signal: controller.signal }),
    ).rejects.toThrow();
    f.choose.mockImplementation(async () => {
      dispose();
      return { id: "one.provider", remember: false };
    });
    await expect(f.run()).rejects.toThrow("Provider unavailable");
  });
  it("keeps versions and unrelated capabilities separate in the settings catalog", async () => {
    const f = await fixture();
    f.add("one");
    f.providers.register(
      "example",
      [
        { ...definition, version: 2, title: "Preview v2" },
        { ...definition, id: "example.translate", title: "Translation" },
      ],
      [],
      new AbortController().signal,
    );
    expect(
      f.providers.catalog(context()).map((item) => [item.id, item.version]),
    ).toEqual([
      [definition.id, 1],
      [definition.id, 2],
      ["example.translate", 1],
    ]);
  });
  it("keeps files.open as a path-normalizing adapter to explicitly registered providers", async () => {
    const f = await fixture();
    registerFileNavigation({
      commands: f.commands,
      providers: f.providers,
    } as unknown as PluginRuntime);
    const opened = vi.fn(async (input) => ({ opened: true, path: input.path }));
    f.commands.register(
      "one",
      [
        {
          id: "one.file",
          title: "File",
          visibility: "public",
          requiredPermissions: [],
          inputSchema: definition.inputSchema,
          run: opened,
        },
      ],
      new AbortController().signal,
    );
    f.providers.register(
      "one",
      [],
      [
        {
          id: "one.file-provider",
          capability: "yomni.files.open",
          version: 1,
          title: "File viewer",
          command: "one.file",
        },
      ],
      new AbortController().signal,
    );
    expect(
      await f.commands.executeHost(
        "yomni.files.open",
        { path: "src/file.ts" },
        context(),
        request,
      ),
    ).toEqual({
      opened: true,
      path: join(directory, "workspace", "src/file.ts"),
    });
    expect(f.approve.mock.calls[0]?.[0].promptForConsent).toBe(false);
    expect(() =>
      f.providers.register("example", [], [], context().signal, false, {
        promptForConsent: false,
      }),
    ).toThrow();
  });
  it("retargets only an opted-in file request and keeps the original caller and location", async () => {
    const f = await fixture(true);
    const workspacePath = join(directory, "sibling");
    const path = join(workspacePath, "file.ts");
    const window = {} as import("electron").BrowserWindow;
    const navigate = vi.fn(async () => ({
      path,
      workspacePath,
      sessionId: "target",
      projectId: "sibling",
      window,
    }));
    registerFileNavigation(
      {
        commands: f.commands,
        providers: f.providers,
      } as unknown as PluginRuntime,
      navigate,
    );
    const open = vi.fn<NonNullable<PluginCommandContribution["run"]>>(
      async (_input, execution) => {
        expect(
          filePanelNavigation(
            execution.context.sessionId,
            execution.context.projectId,
          ),
        ).toMatchObject({ window, switchConversation: true });
        expect(filePanelNavigation("other", "sibling")).toBeUndefined();
        return { opened: true };
      },
    );
    f.commands.register(
      "one",
      [
        {
          id: "one.file",
          visibility: "public",
          title: "File",
          requiredPermissions: [],
          inputSchema: FILE_OPEN_CAPABILITY.inputSchema,
          run: open,
        },
      ],
      context().signal,
    );
    f.providers.register(
      "one",
      [],
      [
        {
          id: "one.file-provider",
          capability: "yomni.files.open",
          version: 1,
          title: "File viewer",
          command: "one.file",
        },
      ],
      context().signal,
    );
    const run = (path: string) =>
      f.commands.executeBound(
        "caller",
        "yomni.files.open",
        {
          path,
          line: 8,
          column: 3,
          preview: true,
          preferOwningWorktree: true,
        },
        context(),
        request,
        ["yomni.files.open"],
      );

    await expect(run(path)).resolves.toEqual({ opened: true });
    expect(open.mock.calls[0]?.[0]).toEqual({
      path,
      line: 8,
      column: 3,
      preview: true,
    });
    expect(open.mock.calls[0]?.[1].context).toMatchObject({
      projectId: "sibling",
      sessionId: "target",
      workspacePath,
    });
    expect(f.approve.mock.calls[0]?.[0].source).toBe("caller");
    expect(filePanelNavigation("target", "sibling")).toBeUndefined();
    await expect(run("ssh://other/home/file.ts")).resolves.toEqual({
      opened: false,
    });
    expect(navigate).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  });

  it("opens the canonical in-worktree file in its source window even when another window is focused", async () => {
    const f = await fixture(true);
    const source = { isDestroyed: () => false, webContents: { send: vi.fn() } };
    const otherWindow = { webContents: { send: vi.fn() } };
    let focused: typeof source | typeof otherWindow = source;
    const scope = context();
    const path = join(scope.workspacePath!, "file.ts");
    const alias = join(scope.workspacePath!, "alias.ts");
    const panel = "one.files";
    const surface = Object.assign(Object.create(SurfaceService.prototype), {
      dataScope: async () => ({
        projectId: scope.projectId,
        path: scope.workspacePath,
      }),
      plugins: {
        commandLocale: () => "en",
        uiList: () => [
          {
            id: panel,
            owner: "one",
            slot: "yomni.ui.panel",
            scope: "project",
            accepts: "file",
          },
        ],
      },
      navigationWindow: () => focused,
      requestUi: async () => ({ title: "File viewer" }),
    }) as SurfaceService;
    registerFileNavigation(
      {
        commands: f.commands,
        providers: f.providers,
      } as unknown as PluginRuntime,
      async () => {
        focused = otherWindow;
        return { path, window: source as unknown as Electron.BrowserWindow };
      },
    );
    f.commands.register(
      "one",
      [
        {
          id: "one.file",
          title: "File",
          visibility: "public",
          requiredPermissions: [],
          inputSchema: FILE_OPEN_CAPABILITY.inputSchema,
          run: async (input, execution) => {
            await surface.openPluginPanel(
              "one",
              execution.context,
              panel,
              JSON.stringify(input),
            );
            return { opened: true };
          },
        },
      ],
      scope.signal,
    );
    f.providers.register(
      "one",
      [],
      [
        {
          id: "one.file-provider",
          capability: "yomni.files.open",
          version: 1,
          title: "File viewer",
          command: "one.file",
        },
      ],
      scope.signal,
    );

    await expect(
      withNativeWindow(source as unknown as Electron.BrowserWindow, () =>
        f.commands.executeBound(
          "caller",
          "yomni.files.open",
          { path: alias, line: 12, column: 5, preferOwningWorktree: true },
          scope,
          request,
          ["yomni.files.open"],
        ),
      ),
    ).resolves.toEqual({ opened: true });
    expect(source.webContents.send).toHaveBeenCalledExactlyOnceWith(
      "surfaces:open-panel",
      {
        id: panel,
        resource: JSON.stringify({ path, line: 12, column: 5 }),
        workspacePath: scope.workspacePath,
        sessionId: scope.sessionId,
        title: "File viewer",
      },
    );
    expect(otherWindow.webContents.send).not.toHaveBeenCalled();
  });
});

it("cancels a pending chooser when its source activation ends without waiting for the chooser", async () => {
  const f = await fixture();
  f.add("one");
  f.add("two");
  const source = new AbortController();
  f.choose.mockImplementation(() => new Promise(() => {}));
  const result = f.providers.execute(
    "caller",
    definition.id,
    1,
    { path: "x" },
    context(),
    request,
    refs,
    undefined,
    source.signal,
  );
  const rejected = expect(result).rejects.toThrow();
  await vi.waitFor(() => expect(f.choose).toHaveBeenCalled());
  source.abort();
  await rejected;
});
it("migrates unversioned preferences without capability-specific mapping", async () => {
  const path = join(directory, "old-defaults.json");
  await writeFile(
    path,
    JSON.stringify({
      "example.preview": "one.provider",
      "yomni.files.open": "yomni.file-manager.panel",
    }),
  );
  const defaults = new DefaultProviderStore(path);
  await defaults.initialize();
  expect(defaults.get("example.preview", 1)).toBe("one.provider");
  expect(defaults.get("yomni.files.open", 1)).toBe("yomni.file-manager.panel");
  expect(defaults.get("example.preview", 2)).toBeUndefined();
});

it("uses the same registration and dispatcher for a host-owned implementation", async () => {
  const f = await fixture();
  const definition = {
    id: "yomni.host.preview",
    version: 1,
    title: "Host preview",
    inputSchema: { type: "object" },
  };
  const signal = new AbortController().signal;
  f.commands.register(
    "yomni.host",
    [
      {
        id: "yomni.host.render",
        title: "Host render",
        visibility: "public",
        requiredPermissions: [],
        inputSchema: { type: "object" },
        run: async () => "host result",
      },
    ],
    signal,
    true,
  );
  f.providers.register(
    "yomni.host",
    [definition],
    [
      {
        id: "yomni.host.viewer",
        capability: definition.id,
        version: 1,
        title: "Host viewer",
        command: "yomni.host.render",
      },
    ],
    signal,
    true,
  );
  expect(
    f.providers.catalog(context()).find((item) => item.id === definition.id)
      ?.providers,
  ).toEqual([{ id: "yomni.host.viewer", title: "Host viewer" }]);
  expect(
    await f.providers.execute(
      "yomni.host",
      definition.id,
      1,
      {},
      context(),
      request,
      [{ id: definition.id, version: 1 }],
    ),
  ).toBe("host result");
});

it("rejects plugin registrations in trusted host namespaces", async () => {
  const f = await fixture();
  expect(() =>
    f.providers.register(
      "yomni.files",
      [{ ...definition, id: "yomni.files.fake" }],
      [],
      new AbortController().signal,
    ),
  ).toThrow("reserved");
  expect(() =>
    f.providers.register(
      "yomni.host.fake",
      [],
      [],
      new AbortController().signal,
    ),
  ).toThrow("reserved");
});
