import { expect, test, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../apps/desktop/src/main/plugin-surfaces/surface-service";
import { NativeConversationRequests } from "../apps/desktop/src/main/plugin-surfaces/native-conversation-requests";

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
    slot: "pal.ui.workbench",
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
    composerList: vi.fn(() => [{ id: "plugin.materials", owner: "plugin" }]),
  };
  const entries = new Map([[entry.id, entry]]);
  const requestUi = vi.fn(async () => ({
    conversationView: { workspaceKey: "canvas" },
  }));
  const conversations = {
    get: vi.fn(async () => ({
      id: "native",
      projectId: "project",
      run: { runId: "accepted", startMessageId: "question" },
      messages: [{ id: "question", role: "user" }],
    })),
  };
  Object.assign(service, {
    entries,
    plugins,
    requestUi,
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
    requestUi,
    conversations,
    send,
    input,
  };
}
test("native conversation requests bind project and workbench, revalidate workspace, and complete through parent", async () => {
  const f = fixture(),
    result = f.service.requestConversation(f.sender as never, f.input);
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
    { sessionId: "native", runId: "accepted" },
  );
  expect(await result).toEqual({
    sessionId: "native",
    runId: "accepted",
    messageId: "question",
  });
});

test("startup receipts require authoritative same-project native run and user message", async () => {
  const f = fixture(),
    result = f.service.requestConversation(f.sender as never, f.input);
  const rejected = expect(result).rejects.toThrow("finish test");
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  const id = f.send.mock.calls[0]![1].requestId;
  await f.service.claimConversationRequest(f.parent as never, id);
  await expect(
    f.service.completeConversationRequest(f.parent as never, id),
  ).rejects.toThrow("identity required");
  await expect(
    f.service.completeConversationRequest(f.parent as never, id, undefined, {
      sessionId: "native",
      runId: "invented",
    }),
  ).rejects.toThrow("identity unavailable");
  f.conversations.get.mockResolvedValueOnce({
    id: "native",
    projectId: "other",
    run: { runId: "accepted", startMessageId: "question" },
    messages: [{ id: "question", role: "user" }],
  });
  await expect(
    f.service.completeConversationRequest(f.parent as never, id, undefined, {
      sessionId: "native",
      runId: "accepted",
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
  await f.service.rebindConversation(f.parent as never, f.entry.id, "native");
  expect(f.entry.request.sessionId).toBe("native");
  expect(f.entries.get(f.entry.id)).toBe(f.entry);
  await f.service.rebindConversation(f.parent as never, f.entry.id, "");
  expect(f.entry.request.sessionId).toBe("");
  f.conversations.get.mockResolvedValueOnce({
    id: "foreign",
    projectId: "other",
    run: { runId: "accepted", startMessageId: "question" },
    messages: [{ id: "question", role: "user" }],
  });
  await expect(
    f.service.rebindConversation(f.parent as never, f.entry.id, "foreign"),
  ).rejects.toThrow("outside workbench project");
  expect(f.entry.request.sessionId).toBe("");
  f.plugins.canReadHistory.mockReturnValue(false);
  await expect(
    f.service.rebindConversation(f.parent as never, f.entry.id, "native"),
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
