import { ComposerInputsClient } from "@anypal/plugin-sdk/composer";
import type { ServiceHandle } from "@anypal/contracts/plugin";
import { ComposerClient } from "@anypal/plugin-sdk/composer-drafts";
import { currentNativeWindow } from "../src/main/platform/native-window-context";
import { expect, test, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";

function fixture() {
  const service = Object.create(SurfaceService.prototype);
  const sender = { isDestroyed: vi.fn(() => false) },
    send = vi.fn();
  const parent = { isDestroyed: vi.fn(() => false), webContents: { send } };
  const entry = {
    id: "surface",
    owner: "plugin",
    projectId: "project",
    visible: true,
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
    { id: "plugin.drafts", owner: "plugin" },
  ]);
  const entries = new Map([[entry.id, entry]]);
  const input = {
    workspaceKey: "canvas",
    draftId: "22222222-2222-4222-8222-222222222222",
    revision: 3,
  };
  const draft = {
    id: input.draftId,
    revision: input.revision,
    reference: {
      providerId: "plugin.drafts",
      resourceId: "source",
      title: "Draft context",
    },
  };
  const view = {
    conversationView: { workspaceKey: "canvas", composerDrafts: [draft] },
  };
  const requestUi = vi.fn(async () => view);
  const composerInputs = new ComposerInputsClient({
    query: {
      apiVersion: 1,
      call: async () => composerCatalog(),
      stream: async function* () {},
      subscribe: async function* () {},
    },
  });
  Object.assign(service, { entries, plugins, requestUi, composerInputs });
  return {
    service,
    sender,
    send,
    parent,
    entry,
    entries,
    descriptor,
    plugins,
    composerCatalog,
    input,
    draft,
    view,
    requestUi,
  };
}

test("draft focus binds only authoritative host identities and registered context", async () => {
  const f = fixture();
  await f.service.focusComposerDraft(f.sender as never, f.input);
  expect(f.requestUi).toHaveBeenCalledTimes(2);
  expect(f.send).toHaveBeenCalledExactlyOnceWith(
    "surfaces:focus-composer-draft",
    {
      ...f.input,
      projectId: "project",
      workbenchId: "plugin.canvas",
      surfaceId: "surface",
      reference: f.draft.reference,
    },
  );
});

test("unavailable surfaces, stale drafts and foreign providers cannot bind the native composer", async () => {
  for (const reason of [
    "unknown",
    "hidden",
    "closed",
    "capability",
    "grant",
    "workspace",
    "missing",
    "revision",
    "provider",
  ] as const) {
    const f = fixture();
    if (reason === "unknown") f.entries.clear();
    if (reason === "hidden") f.entry.visible = false;
    if (reason === "closed") f.sender.isDestroyed.mockReturnValue(true);
    if (reason === "capability")
      f.descriptor.conversationView.nativeRequests = false;
    if (reason === "grant") f.plugins.canReadHistory.mockReturnValue(false);
    if (reason === "workspace") f.view.conversationView.workspaceKey = "other";
    if (reason === "missing") f.view.conversationView.composerDrafts = [];
    if (reason === "revision") f.draft.revision++;
    if (reason === "provider") f.draft.reference.providerId = "foreign.drafts";
    await expect(
      f.service.focusComposerDraft(f.sender as never, f.input),
    ).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
  }
});

test("async reference changes, revocation and workbench rebinding prevent dispatch", async () => {
  for (const reason of ["reference", "grant", "rebind", "remove"] as const) {
    const f = fixture();
    f.requestUi.mockImplementationOnce(async () => structuredClone(f.view));
    f.requestUi.mockImplementationOnce(async () => {
      if (reason === "reference") f.draft.reference.resourceId = "changed";
      if (reason === "grant") f.plugins.canReadHistory.mockReturnValue(false);
      if (reason === "rebind")
        f.entry.request = { ...f.entry.request, sessionId: "other" };
      if (reason === "remove") f.entries.clear();
      return f.view;
    });
    await expect(
      f.service.focusComposerDraft(f.sender as never, f.input),
    ).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
  }
});

test("newer focus rejects a late old revision before it can replace the binding", async () => {
  const f = fixture();
  let release!: (value: typeof f.view) => void;
  f.requestUi.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const old = f.service.focusComposerDraft(f.sender as never, f.input);
  const rejected = expect(old).rejects.toThrow("unavailable");
  f.draft.revision = 4;
  await f.service.focusComposerDraft(f.sender as never, {
    ...f.input,
    revision: 4,
  });
  release(f.view);
  await rejected;
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.send.mock.calls[0]![1].revision).toBe(4);
});

test("focus captures only registered same-owner consumed references and rejects asynchronous ownership changes", async () => {
  for (const mode of [
    "valid",
    "missing",
    "foreign-owner",
    "changed",
  ] as const) {
    const f = fixture();
    const consumed = [
      { providerId: "plugin.nodes", resourceId: "node", revision: "body" },
    ];
    Object.assign(f.draft, { consumedReferences: consumed });
    f.composerCatalog.mockReturnValue([
      { id: "plugin.drafts", owner: "plugin" },
      ...(mode === "missing"
        ? []
        : [
            {
              id: "plugin.nodes",
              owner: mode === "foreign-owner" ? "other" : "plugin",
            },
          ]),
    ]);
    if (mode === "changed") {
      f.requestUi.mockImplementationOnce(async () => structuredClone(f.view));
      f.requestUi.mockImplementationOnce(async () => {
        consumed[0]!.revision = "changed";
        return f.view;
      });
    }
    if (mode === "valid") {
      await f.service.focusComposerDraft(f.sender as never, f.input);
      expect(f.send.mock.calls[0]![1].consumedReferences).toEqual(consumed);
    } else {
      await expect(
        f.service.focusComposerDraft(f.sender as never, f.input),
      ).rejects.toThrow();
      expect(f.send).not.toHaveBeenCalled();
    }
  }
});

test("native draft operations use the public composer client in the actual invoking window", async () => {
  const service = Object.create(SurfaceService.prototype),
    parent = { isDestroyed: () => false };
  const binding = {
    surfaceId: "66666666-6666-4666-8666-666666666666",
    projectId: "navigation",
    workbenchId: "example.canvas",
    workspaceKey: "canvas",
    draftId: "22222222-2222-4222-8222-222222222222",
    revision: 3,
    reference: {
      providerId: "example.canvas.context",
      resourceId: "draft",
      title: "Draft",
    },
  };
  const receipt = {
    sessionId: "33333333-3333-4333-8333-333333333333",
    runId: "44444444-4444-4444-8444-444444444444",
    messageId: "message",
  };
  const call = vi.fn(async (method: string, input: unknown) => {
    expect(currentNativeWindow()).toBe(parent);
    return method === "lookup" ? { revision: 3, receipt } : receipt;
  });
  const composer = new ComposerClient({ call } as unknown as ServiceHandle);
  Object.assign(service, { composer });
  const input = {
    projectId: "navigation",
    sessionId: receipt.sessionId,
    content: "compiled",
    contextMode: "compiled",
    contextInput: "question",
    selection: {
      profileId: "model",
      model: "model",
      reasoningEffort: "default",
    },
  };
  expect(
    await service.startComposerDraft(parent as never, binding, input as never),
  ).toEqual(receipt);
  const { projectId: _navigation, ...data } = input;
  expect(call).toHaveBeenCalledWith(
    "start",
    { binding, input: data },
    undefined,
  );
  expect(await service.composerDraftReceipt(parent as never, binding)).toEqual({
    revision: 3,
    receipt,
  });
  expect(
    await service.commitComposerDraft(parent as never, binding, {
      sessionId: receipt.sessionId,
      runId: receipt.runId,
    }),
  ).toEqual(receipt);
  expect(call).toHaveBeenCalledTimes(3);
});
