import { namedUiOwner } from "./fixtures/named-ui-owner";
import { expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import type { RunId } from "@yomni/contracts";
import type { RunSchedulingOperations } from "@yomni/contracts/run-execution";
import type { PluginSource } from "@yomni/plugin-host";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import { startConversationRuntime } from "../../../tools/test-fixtures/conversation-runtime";
import { runSchedulingProtocol } from "../../../tools/test-fixtures/run-scheduling";

it("ships the scheduler as a default built-in host workbench and dispatches task-owned runs", async () => {
  const defaults = parse(
    await readFile(new URL("../config/default.yml", import.meta.url), "utf8"),
  );
  expect(defaults.profiles.default.plugins["yomni.scheduler"]).toEqual({
    enabled: true,
  });
  const official = JSON.parse(
    await readFile(
      new URL("../config/official-plugins.json", import.meta.url),
      "utf8",
    ),
  );
  expect(
    official.plugins.filter(
      (item: { id: string }) => item.id === "yomni.scheduler",
    ),
  ).toEqual([
    {
      id: "yomni.scheduler",
      directory: "scheduler",
      repository: "ezerror/yomni",
      sourceDirectory: "plugins/scheduler",
    },
  ]);
  const source = await builtSource("scheduler");
  expect(source.manifest.frontends).toBeUndefined();
  expect(source.manifest.hostRenderers?.scheduler?.entry).toBe("main.js");
  const storage = await mkdtemp(join(tmpdir(), "yomni-builtin-scheduler-"));
  const selection = {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium" as const,
  };
  const target = {
    projectId: "project",
    sessionId: "task-conversation",
    selection,
  };
  const prepare = vi.fn(async () => target);
  const start = vi.fn<RunSchedulingOperations["start"]>(async () => ({
    runId: "run" as RunId,
  }));
  const host: Partial<RunSchedulingOperations> = {
    target: async (projectId, sessionId, selection) => ({
      projectId,
      sessionId,
      selection,
    }),
    options: async () => ({
      conversations: [],
      models: [],
      isolatedWorkspaces: false,
    }),
    capture: async () => target,
    prepare,
    start,
    inspect: async () => ({ busy: true, outcome: "running" }),
  };
  let tools!: AgentToolsClient;
  const callers: string[] = [];
  const protocol = runSchedulingProtocol(host, (_operation, context) =>
    callers.push(context.caller),
  );
  const consumer: PluginSource = {
    manifest: {
      id: "example.scheduler-view",
      name: "Schedule tools",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.agent-tools.read"],
      declarations: {},
      consumes: {
        catalog: {
          contract: "yomni.agent-tools.catalog",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    load: async () => ({
      activate: async (context) => {
        tools = new AgentToolsClient({ catalog: context.services!.catalog! });
      },
    }),
  };
  const h = await startConversationRuntime({
    root: storage,
    sources: [
      protocol,
      source,
      await builtSource("agent-tools"),
      consumer,
      namedUiOwner("conversation-views"),
    ],
  });
  const runtime = h.runtime;
  try {
    expect(
      runtime.list().find((row) => row.manifest.id === "yomni.scheduler"),
    ).toMatchObject({ state: "active" });
    expect(
      (await tools.settings()).tools.some(
        (item) => item.definition.id === "schedule_manage",
      ),
    ).toBe(true);
    const view = await runtime.ui.request(
      {
        id: "yomni.scheduler.workbench",
        sessionId: "",
        locale: "zh-CN",
        action: {
          id: "create",
          value: JSON.stringify({
            title: "Review",
            prompt: "Summarize progress",
            projectId: "project",
            selection,
            immediate: true,
          }),
        },
      },
      {
        projectId: "project",
        sessionId: "",
        runId: "ui",
        signal: new AbortController().signal,
      },
    );
    expect(view.data).toMatchObject({
      jobs: [{ ownedConversation: true, target: { sessionId: "" } }],
    });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "" }),
      "Review",
      false,
      expect.objectContaining({
        conversationMode: "native",
      }),
    );
    expect(start).toHaveBeenCalledWith(
      target,
      "Summarize progress",
      expect.any(AbortSignal),
      undefined,
    );
    expect(callers.every((owner) => owner === "yomni.scheduler")).toBe(true);
    const enabled = new Set(
      runtime
        .list()
        .filter(
          (row) =>
            row.state === "active" && row.manifest.id !== "yomni.scheduler",
        )
        .map((row) => row.manifest.id),
    );
    await runtime.reconcile(enabled);
    expect(start.mock.calls[0]![2].aborted).toBe(true);
    expect(
      (await tools.settings()).tools.some(
        (item) => item.definition.id === "schedule_manage",
      ),
    ).toBe(false);
  } finally {
    await h.close();
    await rm(storage, { recursive: true, force: true });
  }
}, 60000);
