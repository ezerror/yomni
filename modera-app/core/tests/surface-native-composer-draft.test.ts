import { expect, test, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../apps/desktop/src/main/plugin-surfaces/surface-service";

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
    composerList: vi.fn(() => [{ id: "plugin.drafts", owner: "plugin" }]),
  };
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
  Object.assign(service, { entries, plugins, requestUi });
  return {
    service,
    sender,
    send,
    parent,
    entry,
    entries,
    descriptor,
    plugins,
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
    f.plugins.composerList.mockReturnValue([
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

function commitFixture() {
  const f = fixture();
  const binding = {
    ...f.input,
    projectId: "project",
    workbenchId: "plugin.canvas",
    surfaceId: "surface",
    reference: f.draft.reference,
  };
  const conversation = {
    projectId: "project",
    deletedAt: undefined as string | undefined,
    run: { runId: "run", startMessageId: "question" },
    messages: [{ id: "question", role: "user", contextMode: "compiled" }],
  };
  const get = vi.fn(async () => conversation),
    invoke = vi.fn(async () => undefined);
  Object.assign(f.entry, {
    composerFrame: true,
    composerBindings: new Map([[binding.draftId, binding]]),
  });
  Object.assign(f.descriptor.conversationView, {
    nativeComposer: true,
    draftCommitAction: "drafts.commit",
  });
  Object.assign(f.service, { conversations: { get }, invoke });
  return {
    ...f,
    binding,
    conversation,
    get,
    invoke,
    started: { sessionId: "new-session", runId: "run" },
  };
}

test("draft commit uses only the exact native startup message and declared action", async () => {
  const f = commitFixture();
  const receipt = await f.service.commitComposerDraft(
    f.parent as never,
    f.binding,
    f.started,
  );
  expect(receipt).toEqual({ ...f.started, messageId: "question" });
  expect(f.invoke).toHaveBeenCalledExactlyOnceWith(f.sender, {
    id: "drafts.commit",
    value: JSON.stringify({
      canvasId: "canvas",
      draftId: f.input.draftId,
      revision: 3,
      sessionId: "new-session",
      messageId: "question",
    }),
  });
  await expect(
    f.service.commitComposerDraft(f.parent as never, f.binding, f.started),
  ).rejects.toThrow();
  expect(f.invoke).toHaveBeenCalledTimes(1);
});

test("foreign, stale and revoked native startup receipts cannot attach a draft", async () => {
  for (const reason of [
    "project",
    "deleted",
    "run",
    "message",
    "mode",
    "revision",
    "revoke",
  ] as const) {
    const f = commitFixture();
    if (reason === "project") f.conversation.projectId = "other";
    if (reason === "deleted") f.conversation.deletedAt = "deleted";
    if (reason === "run") f.conversation.run.runId = "other";
    if (reason === "message") f.conversation.run.startMessageId = "missing";
    if (reason === "mode") f.conversation.messages[0]!.contextMode = "normal";
    if (reason === "revision") f.binding.revision++;
    if (reason === "revoke")
      f.get.mockImplementationOnce(async () => {
        f.plugins.canReadHistory.mockReturnValue(false);
        return f.conversation;
      });
    // Main stores an immutable copy; renderer mutations must not alter it.
    if (reason === "revision")
      Object.assign(f.entry, {
        composerBindings: new Map([
          [f.binding.draftId, { ...f.binding, revision: 3 }],
        ]),
      });
    await expect(
      f.service.commitComposerDraft(f.parent as never, f.binding, f.started),
    ).rejects.toThrow();
    expect(f.invoke).not.toHaveBeenCalled();
  }
});

test("durable receipt is required and binds its exact user even after a newer native run", async () => {
  for (const reason of [
    "missing",
    "revision",
    "session",
    "run",
    "exact",
  ] as const) {
    const f = commitFixture();
    const record = {
      revision: 3,
      receipt: { ...f.started, messageId: "question" },
    };
    if (reason === "revision") record.revision++;
    if (reason === "session") record.receipt.sessionId = "foreign";
    if (reason === "run") record.receipt.runId = "foreign";
    if (reason === "exact") {
      f.conversation.run.runId = "newer-run";
      f.conversation.run.startMessageId = "newer-user";
    }
    Object.assign(f.service, {
      composerStartJournal: {
        lookup: vi.fn(async () => (reason === "missing" ? undefined : record)),
      },
    });
    if (reason === "exact") {
      expect(
        await f.service.commitComposerDraft(
          f.parent as never,
          f.binding,
          f.started,
        ),
      ).toEqual({ ...f.started, messageId: "question" });
      expect(f.invoke).toHaveBeenCalledOnce();
    } else {
      await expect(
        f.service.commitComposerDraft(f.parent as never, f.binding, f.started),
      ).rejects.toThrow("Authoritative");
      expect(f.invoke).not.toHaveBeenCalled();
    }
  }
});

function startupFixture() {
  const f = commitFixture();
  const surfaceId = "66666666-6666-4666-8666-666666666666";
  f.binding.surfaceId = surfaceId;
  f.entry.id = surfaceId;
  f.entries.clear();
  f.entries.set(surfaceId, f.entry);
  const journal = {
    start: vi.fn(async (_scope, validate, execute) => {
      await validate();
      return execute();
    }),
    lookup: vi.fn(async () => ({
      revision: 3,
      receipt: { ...f.started, messageId: "question" },
    })),
  };
  Object.assign(f.service, { composerStartJournal: journal });
  return { ...f, journal };
}
test("guard invokes the standard executor only for the authoritative canvas draft and execution scope", async () => {
  for (const reason of [
    "project",
    "workbench",
    "revision",
    "workspace",
    "hidden",
    "closed",
    "provider",
    "valid",
  ] as const) {
    const f = startupFixture(),
      execute = vi.fn(async () => f.started);
    if (reason === "revision") f.draft.revision++;
    if (reason === "workspace") f.view.conversationView.workspaceKey = "other";
    if (reason === "hidden") f.entry.visible = false;
    if (reason === "closed") f.parent.isDestroyed.mockReturnValue(true);
    if (reason === "provider") f.plugins.composerList.mockReturnValue([]);
    const result = f.service.startComposerDraft(
      f.parent as never,
      f.binding,
      reason === "project" ? "other" : "project",
      reason === "workbench" ? "foreign" : "plugin.canvas",
      execute,
    );
    if (reason === "valid") {
      expect(await result).toEqual({ ...f.started, messageId: "question" });
      expect(execute).toHaveBeenCalledOnce();
      expect(f.journal.start.mock.calls[0]![0]).toMatchObject({
        owner: "plugin",
        projectId: "project",
        workspaceKey: "canvas",
        draftId: f.input.draftId,
        revision: 3,
      });
    } else {
      await expect(result).rejects.toThrow();
      expect(execute).not.toHaveBeenCalled();
    }
  }
});
test("receipt lookup revalidates permission and the current draft after reading the durable record", async () => {
  for (const reason of ["revoke", "revision", "valid"] as const) {
    const f = startupFixture();
    if (reason === "revoke")
      f.journal.lookup.mockImplementationOnce(async () => {
        f.plugins.canReadHistory.mockReturnValue(false);
        return {
          revision: 3,
          receipt: { ...f.started, messageId: "question" },
        };
      });
    if (reason === "revision")
      f.journal.lookup.mockImplementationOnce(async () => {
        f.draft.revision++;
        return {
          revision: 3,
          receipt: { ...f.started, messageId: "question" },
        };
      });
    const result = f.service.composerDraftReceipt(f.parent as never, f.binding);
    if (reason === "valid")
      expect(await result).toEqual({
        revision: 3,
        receipt: { ...f.started, messageId: "question" },
      });
    else await expect(result).rejects.toThrow();
  }
});

test.each([
  "missing",
  "foreign-owner",
  "after-read",
  "before-dispatch",
  "valid",
])("startup rechecks each consumed provider during %s", async (mode) => {
  const f = startupFixture(),
    execute = vi.fn(async () => f.started);
  const consumedReferences = [
    { providerId: "plugin.nodes", resourceId: "node", revision: "body" },
  ];
  Object.assign(f.binding, { consumedReferences });
  Object.assign(f.draft, {
    consumedReferences: structuredClone(consumedReferences),
  });
  const graphProvider = { id: "plugin.drafts", owner: "plugin" };
  f.plugins.composerList.mockReturnValue([
    graphProvider,
    ...(mode === "missing"
      ? []
      : [
          {
            id: "plugin.nodes",
            owner: mode === "foreign-owner" ? "foreign" : "plugin",
          },
        ]),
  ]);
  if (mode === "after-read")
    f.requestUi.mockImplementationOnce(async () => {
      f.plugins.composerList.mockReturnValue([graphProvider]);
      return f.view;
    });
  if (mode === "before-dispatch")
    f.journal.start.mockImplementationOnce(
      async (_scope, validate, dispatch) => {
        f.plugins.composerList.mockReturnValue([graphProvider]);
        await validate();
        return dispatch();
      },
    );
  const result = f.service.startComposerDraft(
    f.parent as never,
    f.binding,
    "project",
    "plugin.canvas",
    execute,
  );
  if (mode === "valid") {
    expect(await result).toEqual({ ...f.started, messageId: "question" });
    expect(execute).toHaveBeenCalledOnce();
  } else {
    await expect(result).rejects.toThrow("binding changed");
    expect(execute).not.toHaveBeenCalled();
  }
});
