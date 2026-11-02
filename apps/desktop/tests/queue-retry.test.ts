import { expect, it } from "vitest";
import type {
  AgentRuntimeFactory,
  Conversation,
  ModelRequest,
  RunEvent,
  SessionId,
} from "@anypal/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";
import { randomUUID } from "node:crypto";
import { attachRunOwner } from "./fixtures/run-owner";

it.each([false, true])(
  "retries once and runs legacy timing markers after the turn (%s)",
  async (legacySafeBoundary) => {
    const owner = await conversationOwner();
    const conversations = owner.conversations;
    const { id } = await conversations.create("p");
    const user = (id: string) => ({
      id,
      role: "user" as const,
      content: id,
      createdAt: new Date().toISOString(),
    });
    const now = new Date().toISOString();
    const seeded: Conversation = {
      id,
      projectId: "p",
      title: "Task",
      createdAt: now,
      updatedAt: now,
      messages: [user("initial")],
      pendingInputs: [
        user("head"),
        {
          ...user("tail"),
          queueTiming: legacySafeBoundary ? "safe-boundary" : "after-turn",
        },
      ],
    };
    let releaseProfile!: () => void;
    const profileGate = new Promise<void>((resolve) => {
      releaseProfile = resolve;
    });
    let profileEntered!: () => void;
    const profileStarted = new Promise<void>((resolve) => {
      profileEntered = resolve;
    });
    let releaseRun!: () => void;
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    const seen: string[][] = [];
    const running = await attachRunOwner(owner, {
      adapter: {
        async *stream(request: ModelRequest) {
          seen.push(
            request.messages
              .filter((message) => message.role !== "system")
              .map((message) => message.id),
          );
          await runGate;
          yield { type: "text-delta", text: "done" };
          yield { type: "completed" };
        },
      },
      resolveProfile: async () => {
        profileEntered();
        await profileGate;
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
    const { service, events } = running;
    const workspace = await running.resources.allocate();
    await running.workflow.setWorkspaceBinding(id, "p", {
      resourceId: workspace.id,
      path: workspace.path,
    });
    await owner.seed({
      ...seeded,
      workspaceBinding: { resourceId: workspace.id, path: workspace.path },
    });
    const input = {
      sessionId: id,
      projectId: "p",
      selection: {
        profileId: "profile",
        model: "fixture",
        reasoningEffort: "none" as const,
      },
    };
    const start = service.retryQueued(input);
    await profileStarted;
    await expect(
      service.deleteMessageTurn(id, "p", "initial", "revision"),
    ).rejects.toThrow("current task");
    await expect(service.retryQueued(input)).rejects.toThrow("启动");
    await expect(
      conversations.changeQueuedInput(id, "p", "head", { remove: true }),
    ).rejects.toThrow("being processed");
    await conversations.changeQueuedInput(id, "p", "tail", {
      content: "editable tail",
    });
    releaseProfile();
    try {
      await expect(start).resolves.toHaveProperty("runId");
      await expect(
        service.deleteMessageTurn(id, "p", "initial", "revision"),
      ).rejects.toThrow("current task");
      await expect(service.retryQueued(input)).rejects.toThrow("运行");
      expect(
        (await conversations.get(id))?.messages.map((message) => message.id),
      ).toEqual(["initial", "head"]);
      expect(
        (await conversations.get(id))?.pendingInputs?.map(
          (message) => message.content,
        ),
      ).toEqual(["editable tail"]);
    } finally {
      releaseRun();
    }
    await expect
      .poll(
        () => events.filter((event) => event.type === "run.completed").length,
      )
      .toBe(2);
    expect(seen[0]).toEqual(["initial", "head"]);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.at(-1)).toBe("tail");
    expect(
      (await conversations.get(id))?.messages.filter(
        (message) => message.id === "tail",
      ),
    ).toHaveLength(1);
    expect(
      (await conversations.get(id))?.messages.filter(
        (message) => message.id === "head",
      ),
    ).toHaveLength(1);
    expect(
      (await conversations.get(id))?.pendingInputs?.map(
        (message) => message.id,
      ),
    ).toEqual([]);
  },
);
