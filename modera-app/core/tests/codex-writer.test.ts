import { expect, it, vi } from "vitest";
import type { AgentRpc } from "../apps/desktop/src/main/connections/transport/stdio-rpc";
vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));
import { resumeCodexThread } from "../apps/desktop/src/main/connections/protocols/codex-writer";
function fixture(turn?: unknown) {
  const request = vi.fn(async (method: string, _params?: unknown) => {
    if (method === "thread/resume")
      throw new Error("thread old already has an active writer");
    if (method === "thread/read") return { thread: { turns: [turn] } };
    if (method === "thread/fork") return { thread: { id: "fork" } };
    throw new Error("Unexpected request");
  });
  return { rpc: { request } as unknown as AgentRpc, request };
}
const signal = () => new AbortController().signal;
it("forks exactly through the confirmed turn without stealing the original writer", async () => {
  const { rpc, request } = fixture();
  expect(
    await resumeCodexThread(
      rpc,
      { model: "model", cwd: "workspace", threadId: "old" },
      { threadId: "old", lastMessageId: "u", lastTurnId: "confirmed" },
      "hello",
      signal(),
    ),
  ).toEqual({ thread: { id: "fork" } });
  expect(request).toHaveBeenLastCalledWith("thread/fork", {
    model: "model",
    cwd: "workspace",
    threadId: "old",
    lastTurnId: "confirmed",
    excludeTurns: true,
  });
  expect(
    request.mock.calls.filter(([method]) => method === "thread/fork"),
  ).toHaveLength(1);
  expect(
    request.mock.calls.some(([method]) =>
      ["turn/start", "turn/interrupt"].includes(method),
    ),
  ).toBe(false);
});
it("never forks or resubmits a pending turn whose result is uncertain", async () => {
  const { rpc, request } = fixture();
  await expect(
    resumeCodexThread(
      rpc,
      {},
      {
        threadId: "old",
        lastMessageId: "u",
        lastTurnId: "confirmed",
        pending: true,
      },
      "hello",
      signal(),
    ),
  ).rejects.toThrow("CODEX_THREAD_BUSY");
  expect(
    request.mock.calls.every(([method]) => method === "thread/resume"),
  ).toBe(true);
});
it("migrates a legacy binding only when the last completed turn exactly matches confirmed Modera input", async () => {
  const { rpc, request } = fixture({
    id: "legacy",
    status: "completed",
    items: [
      { type: "userMessage", content: [{ type: "text", text: "user: hello" }] },
    ],
  });
  await resumeCodexThread(
    rpc,
    {},
    { threadId: "old", lastMessageId: "u" },
    "hello",
    signal(),
  );
  expect(request).toHaveBeenLastCalledWith("thread/fork", {
    threadId: "old",
    lastTurnId: "legacy",
    excludeTurns: true,
  });
});
it.each(["inProgress", "completed"])(
  "does not fork an unconfirmed legacy %s turn",
  async (status) => {
    const { rpc, request } = fixture({
      id: "other",
      status,
      items: [
        {
          type: "userMessage",
          content: [{ type: "text", text: "another task" }],
        },
      ],
    });
    await expect(
      resumeCodexThread(
        rpc,
        {},
        { threadId: "old", lastMessageId: "u" },
        "hello",
        signal(),
      ),
    ).rejects.toThrow("CODEX_THREAD_BUSY");
    expect(
      request.mock.calls.some(([method]) => method === "thread/fork"),
    ).toBe(false);
  },
);
