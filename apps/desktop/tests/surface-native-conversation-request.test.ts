import { ComposerInputsClient } from "@yomni/plugin-sdk/composer";
import { afterEach, expect, test, vi } from "vitest";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginService, ServiceHandle } from "@yomni/contracts/plugin";
import {
  ComposerClient,
  COMPOSER_DRAFTS_CONTRACT,
} from "@yomni/plugin-sdk/composer-drafts";
import { ModelConversationClient } from "@yomni/plugin-sdk/model-profiles";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import { dialog } from "electron";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: { showMessageBox: vi.fn(async () => ({ response: 1 })) },
  session: {},
}));
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { NativeConversationRequests } from "../src/main/plugin-surfaces/native-conversation-requests";
import { materialServiceHandles } from "./fixtures/material-service-handles";

function fixture() {
  const service = Object.create(SurfaceService.prototype);
  const sender = { isDestroyed: vi.fn(() => false), send: vi.fn() },
    send = vi.fn();
  const parent = {
    id: 1,
    isDestroyed: vi.fn(() => false),
    webContents: { send },
  };
  const entry = {
    id: "surface",
    owner: "plugin",
    projectId: "project",
    visible: true,
    slot: "yomni.ui.workbench",
    request: {
      id: "plugin.canvas",
      projectId: "project",
      sessionId: "session",
      locale: "en",
    },
    view: { webContents: sender },
    parent,
  };
  const descriptor = {
    id: "plugin.canvas",
    owner: "plugin",
    conversationView: { placement: "workbench", nativeRequests: true },
  };
  const plugins = {
    uiList: vi.fn(() => [descriptor]),
    canReadHistory: vi.fn(() => true),
  };
  const composerCatalog = vi.fn(() => [
    { id: "plugin.materials", owner: "plugin" },
  ]);
  const entries = new Map([[entry.id, entry]]);
  const requestUi = vi.fn(async () => ({
    conversationView: { workspaceKey: "canvas" },
  }));
  const conversations = {
    get: vi.fn(async () => ({
      id: "22222222-2222-4222-8222-222222222222",
      projectId: "project",
      run: {
        runId: "33333333-3333-4333-8333-333333333333",
        startMessageId: "question",
      },
      messages: [{ id: "question", role: "user" }],
    })),
  };
  const composerInputs = new ComposerInputsClient({
    query: {
      apiVersion: 1,
      call: async () => composerCatalog(),
      stream: async function* () {},
      subscribe: async function* () {},
    },
  });
  const modelCall = vi.fn(async (method: string) =>
    method === "conversationOptions" ? [] : {},
  );
  const modelChoices = new ModelConversationClient({
    call: modelCall,
  } as unknown as ServiceHandle);
  Object.assign(service, {
    modelChoices,
    entries,
    plugins,
    requestUi,
    composerInputs,
    conversations,
    nativeRequests: new NativeConversationRequests(),
  });
  const input = {
    workspaceKey: "canvas",
    content: "Summarize",
    references: [
      {
        providerId: "plugin.materials",
        resourceId: "source",
        title: "Material",
      },
    ],
  };
  return {
    service,
    sender,
    parent,
    entry,
    entries,
    descriptor,
    plugins,
    composerCatalog,
    requestUi,
    conversations,
    modelCall,
    send,
    input,
  };
}
const closes: (() => Promise<void>)[] = [];

test("host workbench requests use the same claim and Composer receipt flow without a guest surface", async () => {
  const f = fixture();
  await connectComposer(f);
  f.entries.clear();
  const source = {
    owner: f.entry.owner,
    projectId: f.entry.projectId,
    request: f.entry.request,
    parent: f.parent as never,
    signal: new AbortController().signal,
    pickedWorkspaceDirectories: new Set<string>(),
    available: () => true,
  };
  const result = f.service.requestHostConversation(source, f.input);
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  const request = f.send.mock.calls[0]![1];
  expect(request).toMatchObject({
    projectId: "project",
    workbenchId: "plugin.canvas",
  });
  await f.service.claimConversationRequest(
    f.parent as never,
    request.requestId,
  );
  await f.service.completeConversationRequest(
    f.parent as never,
    request.requestId,
    undefined,
    {
      sessionId: "22222222-2222-4222-8222-222222222222",
      runId: "33333333-3333-4333-8333-333333333333",
    },
  );
  expect(await result).toMatchObject({ messageId: "question" });
});

test.each(["", "independent"])(
  "standalone native workbenches omit the project field (%s)",
  async (projectId) => {
    const f = fixture();
    const source = {
      owner: f.entry.owner,
      projectId,
      request: { id: f.entry.request.id, sessionId: "", locale: "en" },
      parent: f.parent as never,
      signal: new AbortController().signal,
      pickedWorkspaceDirectories: new Set<string>(),
      available: () => true,
    };
    await expect(
      f.service.requestHostConversation(source, {
        ...f.input,
        workspaceKey: "changed",
      }),
    ).rejects.toThrow("workspace changed");
    expect(f.requestUi).toHaveBeenCalledWith({
      id: "plugin.canvas",
      sessionId: "",
      locale: "en",
    });
  },
);

test("suspending a host workbench after dispatch revokes its pending native request", async () => {
  const f = fixture();
  let active = true;
  const source = {
    owner: f.entry.owner,
    projectId: f.entry.projectId,
    request: f.entry.request,
    parent: f.parent as never,
    signal: new AbortController().signal,
    pickedWorkspaceDirectories: new Set<string>(),
    available: () => active,
  };
  const result = f.service.requestHostConversation(source, f.input);
  const rejected = expect(result).rejects.toThrow("unavailable");
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  active = false;
  await expect(
    f.service.claimConversationRequest(
      f.parent as never,
      f.send.mock.calls[0]![1].requestId,
    ),
  ).rejects.toThrow("unavailable");
  await rejected;
  await expect(f.service.listHostModels(source)).rejects.toThrow("unavailable");
});
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});
async function connectComposer(f: ReturnType<typeof fixture>) {
  const root = await mkdtemp(join(tmpdir(), "native-composer-owner-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  closes.push(async () => {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  });
  const source = (
    id: string,
    permissions: string[],
    service: PluginService,
  ) => ({
    manifest: parsePluginManifest({
      id,
      name: id,
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions,
      contributions: ["permissions", "services"],
      provides: {
        [`${id}.service`]: {
          contract: service.contract,
          apiVersion: 1,
          transport: "clone",
        },
      },
      declarations: {
        provides: {
          permissions: permissions.map((id) => ({
            id,
            title: id,
            description: id,
            scope: "global",
          })),
        },
      },
    }),
    load: async () => ({
      activate: async () => ({
        permissions: permissions.map((id) => ({
          id,
          title: id,
          description: id,
          scope: "global" as const,
        })),
        services: { [`${id}.service`]: service },
      }),
    }),
  });
  // Only the external protocol ports are doubled; the receipt checks execute in the shipped owner.
  runtime.add(
    source(
      "yomni.ui-frames",
      ["yomni.ui-frames.read", "yomni.ui-frames.write"],
      {
        contract: "yomni.platform.ui-frames",
        apiVersion: 1,
        transport: "clone",
        methods: {
          snapshot: {
            requiredPermissions: ["yomni.ui-frames.read"],
            call: async () => {
              throw new Error("No draft frame needed for a standard request");
            },
          },
          action: {
            requiredPermissions: ["yomni.ui-frames.write"],
            call: async () => {
              throw new Error("A receipt must not edit the frame");
            },
          },
        },
      },
    ),
  );
  runtime.add(
    source("yomni.runs", ["yomni.runs.execute"], {
      contract: "yomni.runs.commands",
      apiVersion: 1,
      transport: "clone",
      methods: {
        start: {
          requiredPermissions: ["yomni.runs.execute"],
          call: async () => {
            throw new Error("Already started by the real request recipient");
          },
        },
      },
    }),
  );
  runtime.add(
    source(
      "yomni.conversation-workflow",
      ["yomni.conversation-workflow.read"],
      {
        contract: "yomni.conversations.workflow.query",
        apiVersion: 1,
        transport: "clone",
        methods: {
          get: {
            requiredPermissions: ["yomni.conversation-workflow.read"],
            call: async () => f.conversations.get(),
          },
        },
      },
    ),
  );
  runtime.add(await builtSource("composer"));
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.native",
      name: "Native adapter",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.composer.read", "yomni.composer.write"],
      declarations: {},
      consumes: { drafts: { ...COMPOSER_DRAFTS_CONTRACT, autoBind: true } },
    }),
    load: async () => ({
      activate: async (host) => {
        Object.assign(f.service, {
          composer: new ComposerClient(host.services!.drafts!),
        });
      },
    }),
  });
  await runtime.reconcile(
    new Set(runtime.list().map((row) => row.manifest.id)),
  );
  expect(
    runtime
      .list()
      .filter((row) => row.state !== "active")
      .map((row) => [row.manifest.id, row.error]),
  ).toEqual([]);
}
test("native conversation requests bind project and workbench, revalidate workspace, and complete through the actual Composer owner", async () => {
  const f = fixture();
  await connectComposer(f);
  const result = f.service.requestConversation(f.sender as never, f.input);
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  const request = f.send.mock.calls[0]![1];
  expect(request).toMatchObject({
    ...f.input,
    projectId: "project",
    workbenchId: "plugin.canvas",
  });
  await f.service.claimConversationRequest(
    f.parent as never,
    request.requestId,
  );
  expect(f.requestUi).toHaveBeenCalledTimes(2);
  await f.service.completeConversationRequest(
    f.parent as never,
    request.requestId,
    undefined,
    {
      sessionId: "22222222-2222-4222-8222-222222222222",
      runId: "33333333-3333-4333-8333-333333333333",
    },
  );
  expect(await result).toEqual({
    sessionId: "22222222-2222-4222-8222-222222222222",
    runId: "33333333-3333-4333-8333-333333333333",
    messageId: "question",
  });
});

test("startup receipts are checked by the actual Composer owner before native acknowledgement", async () => {
  const f = fixture();
  await connectComposer(f);
  const result = f.service.requestConversation(f.sender as never, f.input);
  const rejected = expect(result).rejects.toThrow("finish test");
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  const id = f.send.mock.calls[0]![1].requestId;
  await f.service.claimConversationRequest(f.parent as never, id);
  await expect(
    f.service.completeConversationRequest(f.parent as never, id),
  ).rejects.toThrow("identity required");
  await expect(
    f.service.completeConversationRequest(f.parent as never, id, undefined, {
      sessionId: "22222222-2222-4222-8222-222222222222",
      runId: "44444444-4444-4444-8444-444444444444",
    }),
  ).rejects.toThrow("identity unavailable");
  f.conversations.get.mockResolvedValueOnce({
    id: "22222222-2222-4222-8222-222222222222",
    projectId: "other",
    run: {
      runId: "33333333-3333-4333-8333-333333333333",
      startMessageId: "question",
    },
    messages: [{ id: "question", role: "user" }],
  });
  await expect(
    f.service.completeConversationRequest(f.parent as never, id, undefined, {
      sessionId: "22222222-2222-4222-8222-222222222222",
      runId: "33333333-3333-4333-8333-333333333333",
    }),
  ).rejects.toThrow("identity unavailable");
  await f.service.completeConversationRequest(
    f.parent as never,
    id,
    "finish test",
  );
  await rejected;
});

test("workbench conversation rebinding retains the surface and rejects foreign projects", async () => {
  const f = fixture();
  await f.service.rebindConversation(
    f.parent as never,
    f.entry.id,
    "22222222-2222-4222-8222-222222222222",
  );
  expect(f.entry.request.sessionId).toBe(
    "22222222-2222-4222-8222-222222222222",
  );
  expect(f.entries.get(f.entry.id)).toBe(f.entry);
  await f.service.rebindConversation(f.parent as never, f.entry.id, "");
  expect(f.entry.request.sessionId).toBe("");
  f.conversations.get.mockResolvedValueOnce({
    id: "foreign",
    projectId: "other",
    run: {
      runId: "33333333-3333-4333-8333-333333333333",
      startMessageId: "question",
    },
    messages: [{ id: "question", role: "user" }],
  });
  await expect(
    f.service.rebindConversation(f.parent as never, f.entry.id, "foreign"),
  ).rejects.toThrow("outside workbench project");
  expect(f.entry.request.sessionId).toBe("");
  f.plugins.canReadHistory.mockReturnValue(false);
  await expect(
    f.service.rebindConversation(
      f.parent as never,
      f.entry.id,
      "22222222-2222-4222-8222-222222222222",
    ),
  ).rejects.toThrow("binding required");
});
test("unknown/hidden guests, undeclared capability and foreign references cannot request native execution", async () => {
  for (const reason of [
    "unknown",
    "hidden",
    "capability",
    "grant",
    "reference",
    "workspace",
  ] as const) {
    const f = fixture();
    if (reason === "unknown") f.entries.clear();
    if (reason === "hidden") f.entry.visible = false;
    if (reason === "capability")
      f.descriptor.conversationView.nativeRequests = false;
    if (reason === "grant") f.plugins.canReadHistory.mockReturnValue(false);
    if (reason === "reference")
      f.input.references[0]!.providerId = "foreign.materials";
    if (reason === "workspace")
      f.requestUi.mockResolvedValue({
        conversationView: { workspaceKey: "other" },
      });
    await expect(
      f.service.requestConversation(f.sender as never, f.input),
    ).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
  }
});
test("workspace switching or contribution revocation after dispatch prevents claim", async () => {
  for (const reason of ["workspace", "capability", "surface"] as const) {
    const f = fixture(),
      result = f.service.requestConversation(f.sender as never, f.input);
    const rejected = expect(result).rejects.toThrow();
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
    if (reason === "workspace")
      f.requestUi.mockResolvedValue({
        conversationView: { workspaceKey: "other" },
      });
    if (reason === "capability")
      f.descriptor.conversationView.nativeRequests = false;
    if (reason === "surface") f.entries.clear();
    await expect(
      f.service.claimConversationRequest(
        f.parent as never,
        f.send.mock.calls[0]![1].requestId,
      ),
    ).rejects.toThrow();
    await rejected;
  }
});

test("selected material revision is owner-scoped and changing the source prevents claim", async () => {
  const f = fixture();
  Object.assign(f.descriptor.conversationView, { materials: true });
  const revision = "a".repeat(64),
    id = "22222222-2222-4222-8222-222222222222";
  const extractMaterial = vi.fn(async () => ({ revision }));
  Object.assign(f.service, { attachmentFiles: { extractMaterial } });
  Object.assign(f.plugins, materialServiceHandles({ extractMaterial }));
  const result = f.service.requestConversation(f.sender as never, {
    ...f.input,
    sourceMaterial: { id, revision },
  });
  const rejected = expect(result).rejects.toThrow("source changed");
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  expect(extractMaterial).toHaveBeenCalledWith(
    { owner: "plugin", projectId: "project" },
    id,
  );
  extractMaterial.mockResolvedValueOnce({ revision: "b".repeat(64) });
  await expect(
    f.service.claimConversationRequest(
      f.parent as never,
      f.send.mock.calls[0]![1].requestId,
    ),
  ).rejects.toThrow("source changed");
  await rejected;
});

test("native model choices and execution confirmation use the model owner's public presentation", async () => {
  const f = fixture();
  const choices = [
    {
      id: "profile::model",
      name: "Model",
      provider: "Provider",
      vision: false,
      efforts: [],
      defaultEffort: "default",
    },
  ];
  const confirmation = {
    title: "Execution access",
    message: "Allow execution?",
    detail: "Provider execution policy",
    cancelLabel: "Cancel",
    confirmLabel: "Allow",
  };
  f.modelCall.mockImplementation(async (method) =>
    method === "conversationOptions" ? choices : { confirmation },
  );
  expect(await f.service.listModels(f.sender as never)).toEqual(choices);
  const pending = f.service.requestConversation(f.sender as never, {
    ...f.input,
    modelId: "profile::model",
    workspaceGuard: "allow",
  });
  const rejected = expect(pending).rejects.toThrow("finish test");
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  expect(f.modelCall).toHaveBeenCalledWith(
    "inspectConversationRequest",
    { modelId: "profile::model", workspaceGuard: "allow", locale: "en" },
    undefined,
  );
  expect(dialog.showMessageBox).toHaveBeenCalledWith(f.parent, {
    type: "warning",
    buttons: ["Cancel", "Allow"],
    defaultId: 0,
    cancelId: 0,
    title: confirmation.title,
    message: confirmation.message,
    detail: confirmation.detail,
  });
  const requestId = f.send.mock.calls[0]![1].requestId;
  await f.service.claimConversationRequest(f.parent as never, requestId);
  await f.service.completeConversationRequest(
    f.parent as never,
    requestId,
    "finish test",
  );
  await rejected;
});
