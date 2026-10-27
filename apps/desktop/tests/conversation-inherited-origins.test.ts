import { expect, it } from "vitest";
import type { Conversation, SessionId } from "@anypal/contracts";
import { ConversationService } from "../src/main/services/conversation-service";
import { inheritedConversationOrigins } from "../src/main/services/conversation-inherited-origins";

it("resolves only inherited assistant text through real branch ancestry", async () => {
  const records = new Map<SessionId, Conversation>();
  const service = new ConversationService({
    list: async () => [...records.values()],
    get: async (id) => records.get(id) ?? null,
    save: async (value) => {
      records.set(value.id, value);
    },
  });
  const source = await service.create("p");
  await service.appendMessage(
    source.id,
    { id: "user", role: "user", content: "user-only", createdAt: "now" },
    "p",
  );
  await service.appendMessage(
    source.id,
    {
      id: "answer",
      role: "assistant",
      content: "inherited-reference",
      createdAt: "now",
    },
    "p",
  );
  const branch = await service.fork(
    source.id,
    "p",
    "answer",
    async () => {
      throw new Error("no attachments");
    },
    async () => {},
  );
  await service.appendMessage(
    branch.id,
    {
      id: "new",
      role: "assistant",
      content: "new-reference",
      createdAt: "now",
    },
    "p",
  );
  const get = (id: SessionId) => service.get(id);
  const current = (await service.get(branch.id))!;
  expect(
    await inheritedConversationOrigins(current, "inherited-reference", get),
  ).toEqual([source.id]);
  expect(await inheritedConversationOrigins(current, "user-only", get)).toEqual(
    [],
  );
  expect(
    await inheritedConversationOrigins(current, "new-reference", get),
  ).toEqual([]);
  const grandchild = await service.fork(
    branch.id,
    "p",
    "new",
    async () => {
      throw new Error("no attachments");
    },
    async () => {},
  );
  expect(
    await inheritedConversationOrigins(grandchild, "inherited-reference", get),
  ).toEqual([branch.id, source.id]);
  expect(
    await inheritedConversationOrigins(grandchild, "new-reference", get),
  ).toEqual([branch.id]);
  expect(await inheritedConversationOrigins(grandchild, "absent", get)).toEqual(
    [],
  );
  expect(
    await inheritedConversationOrigins(
      {
        ...current,
        messages: [current.messages[2]!],
      },
      "new-reference",
      get,
    ),
  ).toEqual([]);
  records.set(source.id, { ...source, projectId: "other" });
  expect(
    await inheritedConversationOrigins(current, "inherited-reference", get),
  ).toEqual([]);
});
