import { afterEach, expect, it, vi } from "vitest";
import { RemoteHostError } from "@modera/contracts";
import { runApi } from "../apps/desktop/src/renderer/src/app/run-api";

afterEach(() => vi.unstubAllGlobals());

it("reconstructs typed run errors in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      runs: {
        enqueue: async () => ({
          ok: false,
          error: {
            code: "INVALID_STATE",
            source: "session-input-queue",
            message: "无效的追加指令",
            retryable: false,
          },
        }),
      },
    },
  });
  const error = await runApi
    .enqueue({
      runId: "run" as never,
      sessionId: "session" as never,
      projectId: "project",
      content: "hello",
    })
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "session-input-queue",
    message: "无效的追加指令",
    retryable: false,
  });
});
