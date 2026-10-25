import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Conversation, SessionId } from "@anypal/contracts";
import * as atomic from "../src/main/infrastructure/atomic-json";
import { JsonConversationRepository } from "../src/main/infrastructure/json-conversation-repository";
it("shares one index read across concurrent lists and updates the cached snapshot only after saves", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-index-cache-"));
  const spy = vi.spyOn(atomic, "readJson");
  try {
    const repository = new JsonConversationRepository(root);
    await Promise.all(Array.from({ length: 40 }, () => repository.list()));
    expect(
      spy.mock.calls.filter(([path]) => path === join(root, "index.json")),
    ).toHaveLength(1);
    const value: Conversation = {
      id: randomUUID() as SessionId,
      projectId: "p",
      title: "before",
      createdAt: "now",
      updatedAt: "now",
      messages: [],
    };
    await repository.save(value);
    const items = await repository.list();
    expect(items[0]?.title).toBe("before");
    Object.assign(items[0]!, { title: "caller mutation" });
    expect((await repository.list())[0]?.title).toBe("before");
    await repository.save({ ...value, title: "after" });
    expect((await repository.list())[0]?.title).toBe("after");
    await repository.rebuildIndex();
    expect((await repository.list())[0]?.title).toBe("after");
    expect((await new JsonConversationRepository(root).list())[0]?.title).toBe(
      "after",
    );
  } finally {
    spy.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
