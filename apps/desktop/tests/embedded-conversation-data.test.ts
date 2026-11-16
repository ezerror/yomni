import { describe, expect, it, vi } from "vitest";
import { PluginRuntime } from "@yomni/plugin-host";
import type {
  PluginContext,
  PluginManifest,
  ServiceHandle,
  SessionId,
} from "@yomni/contracts";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { join } from "node:path";
import { runEventsFixture } from "./fixtures/run-events";
import { conversationOwner } from "./fixtures/conversation-owner";

describe("embedded conversation service provider", () => {
  it("uses ordinary binding, permission and project checks", async () => {
    const conversation = {
      id: "aee48aaf-974c-4bd4-9b93-56e77809a18b" as SessionId,
      projectId: "one",
      title: "Example",
      updatedAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      delegationSource: {
        owner: "example.agent",
        parentSessionId: "041376d7-7253-4bde-bb4d-18c7da7dd7a7" as SessionId,
        parentRunId: "parent-run" as import("@yomni/contracts").RunId,
        parentToolCallId: "call",
        agentId: "agent",
        agentName: "Researcher",
      },
      messages: [
        {
          id: "message",
          role: "user" as const,
          content: "hello",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const runs = runEventsFixture();
    const provider = await localPluginSource(
      join(import.meta.dirname, "../../../plugins/conversation-views"),
    );
    let handles: PluginContext["services"];
    const consumerManifest: PluginManifest = {
      apiVersion: 1,
      id: "example.track",
      name: "Track",
      version: "1.0.0",
      main: "test",
      permissions: ["yomni.history.read", "yomni.runs.observe"],
      declarations: {},
      consumes: {
        history: {
          contract: "yomni.conversations.history",
          apiVersion: 1,
          autoBind: true,
        },
        events: {
          contract: "yomni.conversations.events",
          apiVersion: 1,
          autoBind: true,
        },
      },
    };
    const fixture = await conversationOwner({
      seed: [conversation],
      sources: [
        ...(await Promise.all(
          ["workspaces", "conversation-workspaces", "history-search"].map(
            (name) =>
              localPluginSource(
                join(import.meta.dirname, "../../../plugins", name),
              ),
          ),
        )),
        provider,
        runs.source,
        {
          manifest: consumerManifest,
          async load() {
            return {
              async activate(context) {
                handles = context.services;
              },
            };
          },
        },
      ],
    });
    const runtime = fixture.runtime;
    try {
      expect(
        runtime.available(consumerManifest.id),
        JSON.stringify(runtime.list()),
      ).toBe(true);
      const history = handles?.history as ServiceHandle;
      const snapshot = (await history.call(
        "snapshot",
        { sessionId: "aee48aaf-974c-4bd4-9b93-56e77809a18b" },
        { projectId: "one" },
      )) as { messages: { text: string }[] };
      expect(snapshot.messages[0]?.text).toBe("hello");
      const frontendHandle = runtime.serviceHandle(
        consumerManifest.id,
        "history",
        "one",
      );
      expect(
        await frontendHandle.call("list", {}, { projectId: "one" }),
      ).toHaveLength(1);
      expect(() =>
        runtime.serviceHandle(consumerManifest.id, "undeclared", "one"),
      ).toThrow();
      await expect(
        history.call(
          "snapshot",
          { sessionId: "aee48aaf-974c-4bd4-9b93-56e77809a18b" },
          { projectId: "two" },
        ),
      ).rejects.toThrow(/unavailable/i);
      expect(
        await history.call(
          "inheritedOrigins",
          {
            sessionId: "aee48aaf-974c-4bd4-9b93-56e77809a18b",
            text: "hello",
          },
          {
            projectId: "one",
            sessionId: "aee48aaf-974c-4bd4-9b93-56e77809a18b",
          },
        ),
      ).toEqual({ sessionIds: [] });
      for (const scope of [
        { projectId: "one" },
        { projectId: "one", sessionId: "another" },
        { projectId: "two", sessionId: "aee48aaf-974c-4bd4-9b93-56e77809a18b" },
      ])
        await expect(
          history.call(
            "inheritedOrigins",
            {
              sessionId: "aee48aaf-974c-4bd4-9b93-56e77809a18b",
              text: "hello",
            },
            scope,
          ),
        ).rejects.toThrow();
      const child = await fixture.domainClient.createDelegate(
        "one",
        conversation.delegationSource,
        {
          prompt: "Research",
          toolIds: [],
          selection: {
            profileId: "profile",
            model: "model",
            reasoningEffort: "none",
          },
          limits: {},
        },
      );
      runs.emit({
        type: "run.started",
        sessionId: "aee48aaf-974c-4bd4-9b93-56e77809a18b" as SessionId,
        runId: "run" as never,
      });
      await vi.waitFor(async () => {
        const page = (await handles?.events?.call(
          "since",
          { cursor: 0 },
          { projectId: "one" },
        )) as { events: { type: string; occurredAt: string }[] };
        expect(page.events.map((event) => event.type)).toEqual([
          "agent.created",
          "run.started",
        ]);
        expect(page.events[0]?.occurredAt).toBe(child.createdAt);
      });
    } finally {
      await runtime.close();
    }
  });
  it("can resolve a declared service alias to the same plugin provider", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "test-storage",
    );
    runtime.add({
      manifest: {
        apiVersion: 1,
        id: "example.self",
        name: "Self",
        version: "1.0.0",
        main: "test",
        permissions: [],
        declarations: {},
        provides: {
          "example.self.data": { contract: "example.data", apiVersion: 1 },
        },
        consumes: {
          self: {
            contract: "example.data",
            apiVersion: 1,
            autoBind: true,
            optional: true,
          },
        },
      },
      async load() {
        return {
          async activate() {
            return {
              services: {
                "example.self.data": {
                  contract: "example.data",
                  apiVersion: 1,
                  methods: {
                    get: {
                      async call() {
                        return { value: 7 };
                      },
                    },
                  },
                },
              },
            };
          },
        };
      },
    });
    try {
      await runtime.reconcile(new Set(["example.self"]));
      expect(
        await runtime.serviceHandle("example.self", "self").call("get", {}),
      ).toEqual({ value: 7 });
      expect(
        await runtime.serviceHandle("example.self", "self", "").call("get", {}),
      ).toEqual({ value: 7 });
    } finally {
      await runtime.close();
    }
  });
});
