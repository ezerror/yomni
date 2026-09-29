import { afterEach, expect, it, vi } from "vitest";
import { RemoteHostError } from "@modera/contracts";
import { conversationApi } from "../apps/desktop/src/renderer/src/app/conversation-api";

afterEach(() => vi.unstubAllGlobals());

it("restores a typed session update failure in the renderer", async () => {
  vi.stubGlobal("window", { modera: { conversations: {
    update: async () => ({ ok: false, error: {
      code: "NOT_FOUND", source: "session-update", message: "对话不存在", retryable: false,
    } }),
  } } });
  await expect(conversationApi.update("missing" as never, { title: "New title" })).rejects.toBeInstanceOf(RemoteHostError);
});
