import { expect, it, vi } from "vitest";
import type {
  Conversation,
  ModelAdapter,
  RunEvent,
  SessionId,
} from "@anypal/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";
import { randomUUID } from "node:crypto";
import { attachRunOwner } from "./fixtures/run-owner";
import type { DesktopRunClient } from "../../../tools/test-fixtures/run-client";

it.each([
  "after-turn",
  "multiple-after-turn",
  "steer",
  "cancel",
  "startup-failure",
  "interrupt",
  "interrupt-timeout",
  "interrupt-delete",
] as const)("default Agent queue scheduling: %s", async (timing) => {
  const owner = await conversationOwner();
  const conversations = owner.conversations;
  const { id } = await conversations.create("p");
  const requests: { runId: string; content: string[] }[] = [];
  let service!: DesktopRunClient;
  let releaseStuck!: () => void;
  const stuck = new Promise<void>((resolve) => {
    releaseStuck = resolve;
  });
  let observeAbort!: () => void;
  const aborted = new Promise<void>((resolve) => {
    observeAbort = resolve;
  });
  const adapter: ModelAdapter = {
    async *stream(request) {
      requests.push({
        runId: request.runId,
        content: request.messages.map((message) => message.content),
      });
      if (requests.length === 1) {
        await service.enqueue({
          runId: request.runId,
          sessionId: id,
          projectId: "p",
          content: "queued correction",
          timing: timing === "steer" ? "steer" : "after-turn",
        });
        if (timing === "multiple-after-turn")
          await service.enqueue({
            runId: request.runId,
            sessionId: id,
            projectId: "p",
            content: "third instruction",
          });
        if (timing === "interrupt") {
          await new Promise<void>((resolve) =>
            request.signal.addEventListener("abort", () => resolve(), {
              once: true,
            }),
          );
          request.signal.throwIfAborted();
        }
        if (timing === "interrupt-timeout") {
          request.signal.addEventListener("abort", observeAbort, {
            once: true,
          });
          await stuck;
          request.signal.throwIfAborted();
        }
        if (timing === "interrupt-delete") {
          request.signal.addEventListener("abort", observeAbort, {
            once: true,
          });
          await stuck;
          request.signal.throwIfAborted();
        }
        if (timing === "cancel") {
          await service.cancel(request.runId);
          request.signal.throwIfAborted();
        }
      }
      yield {
        type: "text-delta",
        text: requests.length === 1 ? "first answer" : "second answer",
      };
      yield { type: "completed" };
    },
  };
  let resolved = 0;
  const running = await attachRunOwner(owner, {
    adapter,
    resolveProfile: async () => {
      if (++resolved > 1 && timing === "startup-failure")
        throw new Error("Profile unavailable for next turn");
      return {
        id: "profile",
        name: "Fixture",
        hasApiKey: false,
        updatedAt: "",
        enabled: true,
        protocol: "openai-chat",
        models: ["fixture"],
        baseUrl: "https://fixture.invalid",
      };
    },
  });
  service = running.service;
  const events = running.events;
  const workspace = await running.resources.allocate();
  await running.workflow.setWorkspaceBinding(id, "p", {
    resourceId: workspace.id,
    path: workspace.path,
  });
  await service.start({
    sessionId: id,
    projectId: "p",
    content: "initial",
    selection: {
      profileId: "profile",
      model: "fixture",
      reasoningEffort: "none",
    },
  });
  if (timing === "interrupt-delete") {
    await expect
      .poll(async () => (await conversations.get(id))?.pendingInputs?.length)
      .toBe(1);
    const messageId = (await conversations.get(id))!.pendingInputs![0]!.id;
    const replacement = service
      .interruptWithQueued({
        sessionId: id,
        projectId: "p",
        messageId,
        selection: {
          profileId: "profile",
          model: "fixture",
          reasoningEffort: "none",
        },
      })
      .catch((error) => error);
    await aborted;
    try {
      await service.deleteSession(id);
    } finally {
      releaseStuck();
    }
    expect(await replacement).toBeInstanceOf(Error);
    expect(await conversations.get(id)).toBeNull();
    expect(
      await owner.records.get({ id, includeDeleted: true }),
    ).toHaveProperty("deletedAt");
    expect(
      (await owner.records.get({ id, includeDeleted: true }))?.messages,
    ).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(events.filter((event) => event.type === "run.started")).toHaveLength(
      1,
    );
    return;
  }
  if (timing === "interrupt-timeout") {
    await expect
      .poll(async () => (await conversations.get(id))?.pendingInputs?.length)
      .toBe(1);
    const queued = (await conversations.get(id))!.pendingInputs![0]!;
    vi.useFakeTimers();
    try {
      const result = service
        .interruptWithQueued({
          sessionId: id,
          projectId: "p",
          messageId: queued.id,
          selection: {
            profileId: "profile",
            model: "fixture",
            reasoningEffort: "none",
          },
        })
        .catch((error) => error);
      await aborted;
      await vi.advanceTimersByTimeAsync(30001);
      expect(await result).toBeInstanceOf(Error);
      expect((await result).message).toContain("has not stopped");
      expect(requests).toHaveLength(1);
      expect((await conversations.get(id))?.pendingInputs?.[0]?.id).toBe(
        queued.id,
      );
    } finally {
      vi.useRealTimers();
      releaseStuck();
    }
    await expect
      .poll(() => events.some((event) => event.type === "run.cancelled"))
      .toBe(true);
    expect(requests).toHaveLength(1);
    return;
  }
  if (timing === "interrupt") {
    await expect
      .poll(async () => (await conversations.get(id))?.pendingInputs?.length)
      .toBe(1);
    const messageId = (await conversations.get(id))!.pendingInputs![0]!.id;
    const request = {
      sessionId: id,
      projectId: "p",
      messageId,
      selection: {
        profileId: "profile",
        model: "fixture",
        reasoningEffort: "none" as const,
      },
    };
    const replacement = service.interruptWithQueued(request);
    await expect(service.interruptWithQueued(request)).rejects.toThrow("启动");
    await replacement;
    expect(
      events.filter((event) => event.type === "run.cancelled"),
    ).toHaveLength(1);
    const cancelledIndex = events.findIndex(
      (event) => event.type === "run.cancelled",
    );
    await expect
      .poll(() => events.filter((event) => event.type === "run.started").length)
      .toBe(2);
    expect(
      events.findIndex(
        (event, index) =>
          index > cancelledIndex && event.type === "run.started",
      ),
    ).toBeGreaterThan(cancelledIndex);
  }
  const completed =
    timing === "multiple-after-turn" ? 3 : timing === "after-turn" ? 2 : 1;
  await expect
    .poll(
      () =>
        events.filter(
          (event) =>
            event.type ===
            (timing === "cancel" ? "run.cancelled" : "run.completed"),
        ).length,
    )
    .toBe(completed);
  if (timing === "startup-failure") {
    await expect
      .poll(() => events.some((event) => event.type === "run.queue.changed"))
      .toBe(true);
    const failed = (await conversations.get(id))?.pendingInputs?.[0];
    expect(failed?.queueFailure?.message).toBe(
      "Profile unavailable for next turn",
    );
    expect(failed?.content).toBe("queued correction");
    expect(requests).toHaveLength(1);
    expect(events.some((event) => event.type === "run.failed")).toBe(false);
    await conversations.changeQueuedInput(id, "p", failed!.id, {
      content: "editable after failure",
    });
    return;
  }
  const conversation = await conversations.get(id);
  if (timing !== "cancel") {
    expect((await owner.runs.get(id))?.data.inputClosed).toBe(true);
    await expect(
      owner.domainClient.queueInput(id, "p", {
        id: "late-after-finish",
        role: "user",
        content: "Late input",
        createdAt: new Date().toISOString(),
      }),
    ).rejects.toThrow();
  }
  if (timing === "cancel") {
    expect(requests).toHaveLength(1);
    expect(
      conversation?.pendingInputs?.map((message) => message.content),
    ).toEqual(["queued correction"]);
    expect(
      conversation?.messages.filter(
        (message) => message.content === "queued correction",
      ),
    ).toHaveLength(0);
  } else {
    expect(requests).toHaveLength(timing === "multiple-after-turn" ? 3 : 2);
    expect(requests[1]?.content).toContain("queued correction");
    if (timing === "steer") expect(requests[0]?.runId).toBe(requests[1]?.runId);
    else expect(requests[0]?.runId).not.toBe(requests[1]?.runId);
    if (timing === "multiple-after-turn") {
      expect(requests[1]?.content).not.toContain("third instruction");
      expect(requests[2]?.content).toContain("third instruction");
      expect(new Set(requests.map((request) => request.runId)).size).toBe(3);
    }
    expect(conversation?.pendingInputs).toEqual([]);
    expect(
      conversation?.messages.filter(
        (message) => message.content === "queued correction",
      ),
    ).toHaveLength(1);
  }
});
