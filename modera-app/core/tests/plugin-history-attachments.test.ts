import { expect, test, vi } from "vitest";
import type { Conversation, SessionId } from "@modera/contracts";
import { PluginHistoryService } from "../apps/desktop/src/main/services/plugin-history-service";

const sessionId = "11111111-1111-4111-8111-111111111111" as SessionId;
const attachmentId = "22222222-2222-4222-8222-222222222222";
const command = {
  action: "attachment" as const,
  sessionId,
  messageId: "user",
  attachmentId,
};
const context = {
  projectId: "project",
  sessionId: "current",
  runId: "run",
  signal: new AbortController().signal,
};
function fixture() {
  const attachment = {
    id: attachmentId,
    name: "Evidence.txt",
    size: 100,
    mimeType: "text/plain",
  };
  const conversation: Conversation = {
    id: sessionId,
    projectId: "project",
    title: "Source",
    createdAt: "now",
    updatedAt: "now",
    messages: [
      {
        id: "user",
        role: "user",
        content: "question",
        createdAt: "now",
        attachments: [attachment],
      },
    ],
  };
  const extract = vi.fn(async (_id: string, _signal?: AbortSignal) => ({
    attachment,
    text: "Source text",
    revision: "raw-source-hash",
    format: "text" as const,
    truncated: false,
    warnings: [],
  }));
  const history = new PluginHistoryService(
    { get: async () => conversation, list: async () => [] },
    undefined,
    { extract },
  );
  return { history, conversation, extract };
}
test("history attachment extraction binds native provenance, propagates cancellation and redacts secrets", async () => {
  const f = fixture();
  f.extract.mockResolvedValueOnce({
    ...(await f.extract(attachmentId)),
    text: "token sk-" + "x".repeat(24),
  });
  f.extract.mockClear();
  const result = (await f.history.execute(command, context)) as {
    text: string;
    revision: string;
  };
  expect(result.text).not.toContain("sk-" + "x".repeat(24));
  expect(result.revision).toBe("raw-source-hash");
  expect(f.extract).toHaveBeenCalledWith(attachmentId, context.signal);
  await expect(
    f.history.execute({ ...command, messageId: "missing" }, context),
  ).rejects.toThrow("source unavailable");
  Object.assign(f.conversation, { projectId: "foreign" });
  await expect(f.history.execute(command, context)).rejects.toThrow(
    "source unavailable",
  );
});
test("deletion or cancellation during extraction rejects instead of releasing stale source text", async () => {
  const f = fixture();
  f.extract.mockImplementationOnce(async () => {
    Object.assign(f.conversation, { deletedAt: "now" });
    return {
      attachment: f.conversation.messages[0]!.attachments![0]!,
      text: "stale",
      revision: "hash",
      format: "text",
      truncated: false,
      warnings: [],
    };
  });
  await expect(f.history.execute(command, context)).rejects.toThrow(
    "source unavailable",
  );
  const controller = new AbortController();
  controller.abort();
  await expect(
    f.history.execute(command, { ...context, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
});

test("independent materials require host-bound ownership and keep project, cancellation and redaction", async () => {
  const attachment = {
    id: attachmentId,
    name: "Source.txt",
    size: 100,
    mimeType: "text/plain",
  };
  const extractMaterial = vi.fn(async () => ({
    attachment,
    text: "token sk-" + "x".repeat(24),
    revision: "raw-source-hash",
    format: "text" as const,
    truncated: false,
    warnings: [],
  }));
  const resolveMaterials = vi.fn(async () => [attachment]);
  const history = new PluginHistoryService(
    { get: async () => null, list: async () => [] },
    undefined,
    { extract: vi.fn(), extractMaterial, resolveMaterials },
  );
  const material = { action: "material" as const, attachmentId };
  await expect(history.execute(material, context)).rejects.toThrow(
    "host-bound",
  );
  expect(extractMaterial).not.toHaveBeenCalled();
  const result = (await history.executeOwned(
    "example.materials",
    material,
    context,
  )) as { text: string; revision: string };
  expect(extractMaterial).toHaveBeenCalledWith(
    { owner: "example.materials", projectId: "project" },
    attachmentId,
    context.signal,
  );
  expect(result.text).not.toContain("sk-" + "x".repeat(24));
  expect(result.revision).toBe("raw-source-hash");
  expect(
    await history.executeOwned(
      "example.materials",
      { ...material, mode: "metadata" },
      context,
    ),
  ).toEqual(attachment);
  expect(resolveMaterials).toHaveBeenCalledWith(
    { owner: "example.materials", projectId: "project" },
    [attachmentId],
  );
  expect(extractMaterial).toHaveBeenCalledOnce();
  await expect(
    history.executeOwned(
      "example.materials",
      { ...material, owner: "foreign" } as typeof material,
      context,
    ),
  ).rejects.toThrow();
  await expect(
    history.executeOwned("example.materials", material, {
      ...context,
      projectId: "",
    }),
  ).rejects.toThrow("selected project");
  const controller = new AbortController();
  controller.abort();
  await expect(
    history.executeOwned("example.materials", material, {
      ...context,
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  extractMaterial.mockImplementationOnce(async () => {
    throw new Error("Material source unavailable");
  });
  await expect(
    history.executeOwned("example.materials", material, context),
  ).rejects.toThrow("source unavailable");
});
