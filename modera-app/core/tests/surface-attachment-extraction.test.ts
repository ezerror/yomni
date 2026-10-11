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
  const sender = {},
    entry = {
      id: "surface",
      owner: "plugin",
      projectId: "project",
      request: { id: "view", sessionId: "session" },
      view: { webContents: sender },
    };
  const conversation = {
    id: "session",
    projectId: "project",
    deletedAt: undefined as number | undefined,
    messages: [{ id: "message", attachments: [{ id: "file" }] }],
  };
  const descriptor = {
    id: "view",
    owner: "plugin",
    conversationView: { placement: "workbench" },
  };
  const extract = vi.fn(async () => ({
    text: "actual native text",
    revision: "source-version",
  }));
  Object.assign(service, {
    entries: new Map([[entry.id, entry]]),
    plugins: {
      canReadHistory: vi.fn(() => true),
      uiList: vi.fn(() => [descriptor]),
    },
    conversations: { get: vi.fn(async () => conversation) },
    attachmentFiles: { extract },
  });
  return { service, sender, entry, conversation, descriptor, extract };
}

test("guest reads native attachment through verified message provenance only", async () => {
  const f = fixture();
  expect(
    await f.service.extractConversationAttachment(
      f.sender as never,
      "session",
      "message",
      "file",
    ),
  ).toMatchObject({ text: "actual native text" });
  expect(f.extract).toHaveBeenCalledWith("file");
  await expect(
    f.service.extractConversationAttachment(
      {} as never,
      "session",
      "message",
      "file",
    ),
  ).rejects.toThrow("history unavailable");
  await expect(
    f.service.extractConversationAttachment(
      f.sender as never,
      "session",
      "message",
      "foreign",
    ),
  ).rejects.toThrow("source unavailable");
  await expect(
    f.service.extractConversationAttachment(
      f.sender as never,
      "session",
      "foreign",
      "file",
    ),
  ).rejects.toThrow("source unavailable");
  expect(f.extract).toHaveBeenCalledTimes(1);
});

test("foreign projects, deleted history and cross-session non-workbench requests reject before parsing", async () => {
  const f = fixture();
  f.conversation.projectId = "foreign";
  await expect(
    f.service.extractConversationAttachment(
      f.sender as never,
      "session",
      "message",
      "file",
    ),
  ).rejects.toThrow("source unavailable");
  f.conversation.projectId = "project";
  f.conversation.deletedAt = 1;
  await expect(
    f.service.extractConversationAttachment(
      f.sender as never,
      "session",
      "message",
      "file",
    ),
  ).rejects.toThrow("source unavailable");
  f.conversation.deletedAt = undefined;
  f.descriptor.conversationView.placement = "inline";
  await expect(
    f.service.extractConversationAttachment(
      f.sender as never,
      "other",
      "message",
      "file",
    ),
  ).rejects.toThrow("view scope");
  expect(f.extract).not.toHaveBeenCalled();
});

test("revocation or source removal during parsing never releases the parsed content", async () => {
  for (const revoke of ["permission", "view", "attachment"] as const) {
    const f = fixture();
    f.extract.mockImplementationOnce(async () => {
      if (revoke === "permission")
        (f.service as any).plugins.canReadHistory.mockReturnValue(false);
      if (revoke === "view") (f.service as any).entries.clear();
      if (revoke === "attachment") f.conversation.messages[0]!.attachments = [];
      return { text: "must not escape", revision: "source-version" };
    });
    await expect(
      f.service.extractConversationAttachment(
        f.sender as never,
        "session",
        "message",
        "file",
      ),
    ).rejects.toThrow(/unavailable/);
  }
});
