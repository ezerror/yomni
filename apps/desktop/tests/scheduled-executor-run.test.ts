import { expect, it, vi } from "vitest";
import { getEventListeners } from "node:events";
import type {
  ConversationExecutorDefinition,
  ModelRequest,
} from "@yomni/contracts";
import type { RunExecutionTarget } from "@yomni/contracts/run-execution";
import type { PluginSource } from "@yomni/plugin-host";
import { createExecutorSource } from "@yomni/plugin-sdk/executors";
import { createToolProvider } from "@yomni/plugin-sdk/tool-provider";
import {
  builtSource,
  runOwnerFixture,
} from "../../../tools/test-fixtures/run-owner-vitest";

const selection = {
  profileId: "profile",
  model: "model",
  reasoningEffort: "none" as const,
};
async function harness(stall = false, delegate = true) {
  const calls: ModelRequest[] = [],
    definitions = new Map<string, ConversationExecutorDefinition>();
  const resolve = vi.fn();
  const roles: PluginSource[] = ["example.alpha", "other.beta"].map((owner) => {
    definitions.set(owner, {
      id: "worker",
      name: owner,
      kind: "agent",
      revision: "1",
      role: {
        id: "worker",
        name: owner,
        prompt: `${owner} original instructions`,
        tools: ["read_fixture"],
        selection: { ...selection, model: "worker-model" },
      },
    });
    return {
      manifest: {
        id: owner,
        name: owner,
        version: "1",
        apiVersion: 1,
        main: "test",
        permissions: ["yomni.executors.read"],
        optionalPermissions: ["yomni.executors.read"],
        declarations: {},
        provides: {
          [`${owner}.source`]: {
            contract: "yomni.executors.source",
            apiVersion: 1,
          },
        },
      },
      load: async () => ({
        activate: async (host) => ({
          services: {
            [`${owner}.source`]: createExecutorSource(host, {
              list: async () => ({
                title: owner,
                items: [{ id: "worker", name: owner, kind: "agent" }],
              }),
              resolve: async (id) => {
                resolve({ source: `${owner}.source`, id });
                return definitions.get(owner)!;
              },
            }),
          },
        }),
      }),
    };
  });
  const tools = ["read_fixture", "write_fixture"].map((id) => ({
    id,
    title: id,
    description: id,
    requiredPermissions: [],
    workspaceEffects: "none" as const,
    inputSchema: { type: "object" as const },
    loadingMode: "resident" as const,
  }));
  const toolSource: PluginSource = {
    manifest: {
      id: "example.tools",
      name: "Tools",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: [],
      declarations: {},
      tools,
      provides: {
        "example.tools.provider": {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
        },
      },
      consumes: {
        toolAuthorizations: {
          contract: "yomni.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    },
    load: async () => ({
      activate: async (host) => ({
        services: {
          "example.tools.provider": createToolProvider(
            host,
            tools.map((definition) => ({
              definition,
              execute: async () => "done",
            })),
          ),
        },
      }),
    }),
  };
  const h = await runOwnerFixture({
    broadPermissions: delegate,
    profile: {
      id: "profile",
      name: "Test model",
      enabled: true,
      protocol: "openai-chat",
      baseUrl: "https://example.invalid",
      defaultModel: "model",
      models: ["model", "worker-model"],
      hasApiKey: false,
      updatedAt: "",
    },
    sources: [await builtSource("executors"), ...roles, toolSource],
    adapter: {
      async *stream(request) {
        calls.push(request);
        if (stall)
          await new Promise<void>((done, reject) => {
            const abort = () => reject(request.signal.reason);
            request.signal.addEventListener("abort", abort, { once: true });
            if (request.signal.aborted) abort();
          });
        yield { type: "text-delta", text: "Task result" };
        yield { type: "completed" };
      },
    },
  });
  const target = async (projectId?: string): Promise<RunExecutionTarget> => {
    const conversation = await h.workflow.create(projectId),
      resource = await h.resources.allocate();
    await h.workflow.setWorkspaceBinding(conversation.id, projectId, {
      resourceId: resource.id,
      path: resource.path,
    });
    await h.client.bindScheduledSource(conversation.id, {
      owner: "test.consumer",
      taskId: conversation.id,
      workbenchId: "example.tasks",
      ...(projectId ? { projectId } : {}),
    });
    return {
      ...(projectId ? { projectId } : {}),
      sessionId: conversation.id,
      selection,
      workspaceResource: resource.id,
    };
  };
  const settle = async (value: RunExecutionTarget) => {
    await expect
      .poll(() => h.client.isSessionBusy(value.sessionId))
      .toBe(false);
    return h.workflow.get(
      value.sessionId as import("@yomni/contracts").SessionId,
    );
  };
  const enable = async (id: string, on: boolean) => {
    if (on) h.selected.add(id);
    else h.selected.delete(id);
    await h.runtime.reconcile(h.selected);
  };
  return {
    ...h,
    target,
    settle,
    enable,
    requests: calls,
    definitions,
    resolve,
  };
}

it("runs unrelated executor sources with the same local ID through a frozen ordinary policy", async () => {
  const h = await harness();
  for (const source of ["example.alpha", "other.beta"]) {
    const target = await h.target(),
      executor = { source: `${source}.source`, id: "worker" };
    const lifetime = new AbortController();
    await h.scheduling.start(target, "First task", lifetime.signal, {
      executor,
    });
    const first = await h.settle(target);
    await expect
      .poll(() => getEventListeners(lifetime.signal, "abort").length)
      .toBe(0);
    expect(first?.executionBinding).toMatchObject({
      reference: executor,
      owner: source,
      revision: "1",
      execution: {
        prompt: `${source} original instructions`,
        toolIds: ["read_fixture"],
        selection: { model: "worker-model" },
      },
    });
    expect(h.requests.at(-1)?.tools.map((tool) => tool.id)).toEqual([
      "read_fixture",
      "yomni_tool_search",
      "yomni_tool_call",
    ]);
    expect(JSON.stringify(h.requests.at(-1)?.messages)).toContain(
      `${source} original instructions`,
    );
    h.definitions.set(source, {
      ...h.definitions.get(source)!,
      revision: "2",
      role: {
        id: "worker",
        name: source,
        prompt: "Changed instructions",
        tools: "inherit",
      },
    });
    await h.scheduling.start(
      target,
      "Follow up",
      new AbortController().signal,
      { executor },
    );
    const next = await h.settle(target);
    expect(next?.executionBinding).toEqual(first?.executionBinding);
    expect(h.requests.at(-1)?.tools.map((tool) => tool.id)).toEqual([
      "read_fixture",
      "yomni_tool_search",
      "yomni_tool_call",
    ]);
    expect(
      h.resolve.mock.calls.filter(
        ([reference]) => reference.source === executor.source,
      ),
    ).toHaveLength(1);
  }
});

it("uses scheduling authority for default and selected tasks and requires it again for retained executors", async () => {
  const h = await harness(false, false),
    target = await h.target();
  await h.scheduling.start(
    target,
    "Default task",
    new AbortController().signal,
  );
  expect((await h.settle(target))?.executionBinding).toBeUndefined();
  const selected = await h.target();
  await h.scheduling.start(selected, "Selected", new AbortController().signal, {
    executor: { source: "other.beta.source", id: "worker" },
  });
  expect((await h.settle(selected))?.executionBinding?.owner).toBe(
    "other.beta",
  );
  await expect(
    h.consumer.withCallPolicy!({ permissionBudget: [] }, () =>
      h.scheduling.start(selected, "Denied", new AbortController().signal),
    ),
  ).rejects.toThrow(/authorized|permission/);
  const foreign = await h.workflow.create(undefined);
  await h.workflow.setScheduledSource(foreign.id, {
    owner: "another.scheduler",
    taskId: "other",
    workbenchId: "example.tasks",
  });
  await expect(
    h.scheduling.start(
      { sessionId: foreign.id, selection },
      "Not owned",
      new AbortController().signal,
    ),
  ).rejects.toThrow("not owned");
});

it("rejects unavailable references and replacing an established executor without fallback", async () => {
  const h = await harness(),
    target = await h.target(),
    executor = { source: "example.alpha.source", id: "worker" };
  await h.enable("example.alpha", false);
  await expect(
    h.scheduling.start(target, "Unavailable", new AbortController().signal, {
      executor,
    }),
  ).rejects.toThrow(/Enable|available|可用/);
  expect(
    (
      await h.workflow.get(
        target.sessionId as import("@yomni/contracts").SessionId,
      )
    )?.messages,
  ).toEqual([]);
  await h.enable("example.alpha", true);
  await h.scheduling.start(target, "Available", new AbortController().signal, {
    executor,
  });
  await h.settle(target);
  await expect(
    h.scheduling.start(target, "Different", new AbortController().signal, {
      executor: { source: "other.beta.source", id: "worker" },
    }),
  ).rejects.toThrow(/新建会话|new conversation/);
  expect(h.requests).toHaveLength(1);
});

it("cancels the actual run when its caller lifetime ends or its source is disabled", async () => {
  const h = await harness(true);
  for (const cause of ["caller", "provider"] as const) {
    const target = await h.target(),
      lifetime = new AbortController();
    await h.scheduling.start(target, "Task", lifetime.signal, {
      executor: { source: "example.alpha.source", id: "worker" },
    });
    await vi.waitFor(() =>
      expect(
        h.requests.some((request) => request.sessionId === target.sessionId),
      ).toBe(true),
    );
    if (cause === "caller") lifetime.abort();
    else await h.enable("example.alpha", false);
    expect((await h.settle(target))?.run?.status).toBe("cancelled");
  }
});
