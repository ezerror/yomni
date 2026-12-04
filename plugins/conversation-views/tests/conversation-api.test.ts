import { stubFrontendServiceCall } from "../../../tools/test-fixtures/frontend-service";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteHostError } from "@yomni/contracts";
import { conversationApi } from "../ui/app/conversation-api";

afterEach(() => vi.unstubAllGlobals());

it("restores a typed session update failure in the renderer", async () => {
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "NOT_FOUND",
      source: "session-update",
      message: "对话不存在",
      retryable: false,
    },
  }));
  await expect(
    conversationApi.update("missing" as never, { title: "New title" }),
  ).rejects.toBeInstanceOf(RemoteHostError);
});

it("restores a typed session deletion failure in the renderer", async () => {
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "session-delete",
      message: "无效的对话删除请求",
      retryable: false,
    },
  }));
  await expect(
    conversationApi.delete("missing" as never),
  ).rejects.toMatchObject({
    code: "INVALID_STATE",
    source: "session-delete",
  });
});

it("unwraps session reads and preserves expected project errors", async () => {
  stubFrontendServiceCall((request) => {
    switch (request.method) {
      case "list":
        return {
          ok: false,
          error: {
            code: "NOT_FOUND",
            source: "project-catalog",
            message: "项目不存在",
            retryable: false,
          },
        };
      case "create":
        return { ok: true, value: { id: "draft" } };
      case "getForDisplay":
        return { ok: true, value: null };
      default:
        throw new Error("Unexpected service method");
    }
  });
  await expect(conversationApi.list("missing")).rejects.toMatchObject({
    code: "NOT_FOUND",
    source: "project-catalog",
  });
  await expect(conversationApi.create("default")).resolves.toMatchObject({
    id: "draft",
  });
  await expect(conversationApi.get("missing" as never)).resolves.toBeNull();
});

it("routes saved question search through the conversation catalog with an exact project scope", async () => {
  const respond = vi.fn(() => ({ ok: true as const, value: { hits: [] } }));
  stubFrontendServiceCall(respond);
  const sessionId = "11111111-1111-4111-8111-111111111111";
  await expect(
    conversationApi.searchUserMessages(sessionId, "independent", "query", 17),
  ).resolves.toEqual({ hits: [] });
  expect(respond).toHaveBeenCalledExactlyOnceWith({
    alias: "conversationCatalog",
    method: "searchUserMessages",
    input: { sessionId, query: "query", offset: 17 },
    scope: { sessionId, projectId: undefined },
  });
});
