import { describe, expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import type {
  PluginContext,
  ToolContext,
  StartRunInput,
} from "@anypal/contracts";
import {
  EXECUTOR_SOURCE_SLOT,
  EXECUTOR_CATALOG_CONTRACT,
  HOST_CAPABILITIES,
  requiredHostCapabilities,
  hostCompatibilityIssues,
} from "@anypal/contracts";
import {
  executorSource,
  EXECUTOR_OWNER,
} from "../src/main/plugins/embedded/executors";
import { ExecutorCatalogService } from "../src/main/services/executor-catalog-service";
import { prepareConversationExecution } from "../src/main/services/conversation-execution";
import { delegationContext } from "../src/main/plugins/plugin-delegation-context";

const context: ToolContext = {
  projectId: "project",
  sessionId: "",
  runId: "",
  signal: new AbortController().signal,
};
const selection = {
  profileId: "api",
  model: "model",
  reasoningEffort: "medium" as const,
};
describe("public conversation executor catalog", () => {
  it("admits the executor catalog read permission as a supported host capability for unrelated consumers", () => {
    for (const id of ["example.catalog-consumer", "other.task-manager"]) {
      const manifest = parsePluginManifest({
        id,
        name: "Executor catalog consumer",
        version: "1.0.0",
        apiVersion: 1,
        main: "index.cjs",
        permissions: ["pal.app-executors.read"],
        consumes: {
          executors: { ...EXECUTOR_CATALOG_CONTRACT, autoBind: true },
        },
        declarations: {},
      });
      expect(requiredHostCapabilities(manifest)).toMatchObject({
        "pal.permission.app-executors.read": 1,
      });
      expect(hostCompatibilityIssues(manifest)).toEqual([]);
      const {
        "pal.permission.app-executors.read": _executorRead,
        ...withoutExecutorRead
      } = HOST_CAPABILITIES;
      expect(hostCompatibilityIssues(manifest, withoutExecutorRead)).toEqual([
        "Unsupported host capability: pal.permission.app-executors.read@1",
      ]);
    }
  });

  it("exposes resolve through declared read access and binds session context to the host scope", async () => {
    const resolve = vi.fn(async (_reference, _context) => ({
      owner: "example.alpha",
      definition: {
        id: "role",
        name: "Role",
        revision: "1",
        kind: "agent",
        role: { id: "r", name: "Role", prompt: "read" },
      },
    }));
    const source = executorSource(() => ({ resolve }) as never);
    expect(source.manifest.declarations?.provides?.access).toContainEqual(
      expect.objectContaining({
        target: {
          kind: "service-method",
          contract: "pal.conversations.executors",
          operation: "resolve",
        },
        effect: "read",
        scope: "project",
      }),
    );
    const module = await source.load();
    const contributions = await module.activate({} as PluginContext);
    const method =
      contributions!.services![`${EXECUTOR_OWNER}.catalog`]!.methods.resolve!;
    expect(method.requiredPermissions).toContain(`${EXECUTOR_OWNER}.read`);
    const reference = { source: "example.alpha.source", id: "role" };
    const scope = {
      caller: "unrelated.consumer",
      projectId: "project",
      depth: 1,
      signal: context.signal,
    };
    await method.call({ reference, projectId: "project" }, scope);
    expect(resolve).toHaveBeenLastCalledWith(
      reference,
      expect.objectContaining({
        projectId: "project",
        sessionId: "",
        signal: scope.signal,
      }),
    );
    const sessionId = "1fb1fb79-52db-4ca7-8993-bd2fad8be2c1";
    await expect(
      method.call({ reference, projectId: "project", sessionId }, scope),
    ).rejects.toThrow("scope mismatch");
    await expect(
      method.call({ reference, projectId: "elsewhere" }, scope),
    ).rejects.toThrow("scope mismatch");
    await method.call(
      { reference, projectId: "project", sessionId },
      { ...scope, sessionId },
    );
    expect(resolve).toHaveBeenLastCalledWith(
      reference,
      expect.objectContaining({ sessionId }),
    );
    const lifetime = new AbortController();
    lifetime.abort();
    await expect(
      method.call(
        { reference, projectId: "project" },
        { ...scope, signal: lifetime.signal },
      ),
    ).rejects.toThrow();
    expect(resolve).toHaveBeenCalledTimes(2);
  });
  it("does not let a retained plugin API use a replacement activation", async () => {
    const lifetime = new AbortController();
    const list = vi.fn(async () => []);
    const api = delegationContext(
      () => ({ api: () => ({ list }) }) as never,
      "provider",
      lifetime.signal,
    );
    await api.list(context);
    lifetime.abort();
    expect(() => api.list(context)).toThrow();
    expect(list).toHaveBeenCalledOnce();
  });
  it("uses the same private command and data-slot route for the default and two unrelated plugins", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    const catalog = new ExecutorCatalogService({
      sources: (context) =>
        runtime.slots
          .resolve(
            EXECUTOR_OWNER,
            EXECUTOR_SOURCE_SLOT,
            { projectId: context.projectId },
            context.projectId!,
          )
          .matches.map((entry) => ({
            id: entry.contribution.id,
            owner: entry.owner,
            content: entry.contribution.content,
          })),
      invoke: async (id, operation, input, context) => {
        const entry = runtime.slots
          .resolve(
            EXECUTOR_OWNER,
            EXECUTOR_SOURCE_SLOT,
            { projectId: context.projectId },
            context.projectId!,
          )
          .matches.find((entry) => entry.contribution.id === id)!;
        return runtime.commands.executeBound(
          entry.owner,
          entry.contribution.content[operation] as string,
          input,
          context,
          {
            id: EXECUTOR_SOURCE_SLOT,
            sessionId: "",
            locale: "zh-CN",
            projectId: context.projectId!,
          },
          entry.contribution.commands!,
        );
      },
    });
    runtime.add(executorSource(() => catalog));
    for (const owner of ["example.alpha", "other.beta"]) {
      const commands = ["list", "resolve"].map((op) => ({
        id: `${owner}.${op}`,
        title: "Role",
        visibility: "private" as const,
        readOnly: true,
        requiredPermissions: [],
        inputSchema: { type: "object" },
      }));
      const slots = [
        {
          id: `${owner}.source`,
          target: { slot: EXECUTOR_SOURCE_SLOT, version: 1 },
          content: {
            title: owner,
            ...(owner === "example.alpha"
              ? { settings: true }
              : { panelId: `${owner}.panel` }),
            list: commands[0]!.id,
            resolve: commands[1]!.id,
          },
          commands: commands.map((c) => c.id),
        },
      ];
      const ui = ["hero", "context", "body"].map((slot) => ({
        id: `${owner}.${slot}`,
        slot: `pal.conversation.welcome.${slot}` as "pal.conversation.welcome.body",
        requiredPermissions: [],
        render: async () => ({
          title: owner,
          children: [{ type: "text" as const, text: owner }],
        }),
      }));
      runtime.add({
        manifest: parsePluginManifest({
          id: owner,
          name: owner,
          version: "1.0.0",
          apiVersion: 1,
          main: "embedded",
          declarations: {
            provides: {
              commands,
              ui: ui.map(({ id, slot }) => ({
                id,
                slot,
                description: "Welcome",
              })),
            },
            consumes: { slots },
          },
        }),
        async load() {
          return {
            async activate() {
              return {
                commands: commands.map((command, index) => ({
                  ...command,
                  run: () => {
                    const item = {
                      id: "same-local-id",
                      name: owner,
                      kind: "agent",
                    };
                    return index
                      ? {
                          ...item,
                          revision: "1",
                          role: { id: "role", name: owner, prompt: "Read" },
                        }
                      : [item];
                  },
                })),
                slotContributions: slots,
                ui,
              };
            },
          };
        },
      });
    }
    try {
      await runtime.reconcile(
        new Set([EXECUTOR_OWNER, "example.alpha", "other.beta"]),
      );
      expect(
        runtime
          .list()
          .filter((item) => item.state === "error")
          .map((item) => item.error),
      ).toEqual([]);
      const result = await catalog.list(context);
      expect(result.unavailable).toEqual([]);
      expect(result.managers).toEqual([
        {
          source: "example.alpha.source",
          title: "example.alpha",
          settingsId: "example.alpha",
        },
        {
          source: "other.beta.source",
          title: "other.beta",
          panelId: "other.beta.panel",
        },
      ]);
      expect(result.items.map((item) => item.kind).sort()).toEqual([
        "agent",
        "agent",
        "default",
      ]);
      expect(
        new Set(result.items.map((item) => item.reference.source)).size,
      ).toBe(3);
      const reference = result.items.find(
        (item) => item.name === "other.beta",
      )!.reference;
      expect((await catalog.resolve(reference, context)).owner).toBe(
        "other.beta",
      );
      await runtime.reconcile(new Set([EXECUTOR_OWNER, "example.alpha"]));
      expect((await catalog.list(context)).items).toHaveLength(2);
      await expect(catalog.resolve(reference, context)).rejects.toThrow(
        "不可用",
      );
    } finally {
      await runtime.close();
    }
  });

  it("isolates malformed providers and rejects mismatched identities and duplicate members", async () => {
    const sources = ["good", "bad"].map((id) => ({
      id,
      owner: id,
      content: { title: id },
    }));
    let value: unknown = {
      id: "wrong",
      name: "role",
      kind: "agent",
      revision: "1",
      role: { id: "r", name: "R", prompt: "read" },
    };
    const catalog = new ExecutorCatalogService({
      sources: () => sources,
      invoke: async (source, operation) =>
        operation === "resolve"
          ? value
          : source === "good"
            ? [{ id: "r", name: "R", kind: "agent" }]
            : [{ id: "r" }],
    });
    expect(await catalog.list(context)).toMatchObject({
      unavailable: ["bad"],
      items: [{ name: "R" }],
    });
    await expect(
      catalog.resolve({ source: "good", id: "r" }, context),
    ).rejects.toThrow("配置不完整");
    const role = { id: "r", name: "R", prompt: "read" };
    value = {
      id: "r",
      name: "Team",
      kind: "team",
      revision: "1",
      role,
      members: [role, role],
    };
    await expect(
      catalog.resolve({ source: "good", id: "r" }, context),
    ).rejects.toThrow("重复");
  });

  it("freezes model, tool policy and members and reuses the snapshot on follow-ups", async () => {
    const role = {
      id: "lead",
      name: "Lead",
      prompt: "coordinate",
      tools: "inherit" as const,
    };
    const member = {
      id: "review",
      name: "Review",
      prompt: "read",
      icon: "code" as const,
    };
    const resolve = vi.fn(async () => ({
      owner: "any.provider",
      definition: {
        id: "team",
        name: "Team",
        icon: "users" as const,
        kind: "team" as const,
        revision: "1",
        role,
        members: [member],
      },
    }));
    const resolveExecution = vi.fn(
      async (definition, _fallback, _context, _workflow, _primary) => ({
        prompt: definition.prompt,
        toolIds: ["read"],
        selection: { ...selection },
        limits: { maxSteps: 30 },
      }),
    );
    const input = {
      projectId: "project",
      sessionId: "session",
      content: "work",
      selection,
      executor: { source: "any.provider.source", id: "team" },
    } as StartRunInput;
    const binding = await prepareConversationExecution(
      input,
      undefined,
      resolve,
      { resolveExecution } as never,
      context,
    );
    expect(binding?.icon).toBe("users");
    expect(binding?.members[0]?.icon).toBe("code");
    member.prompt = "changed";
    expect(binding?.members[0]?.prompt).toBe("read");
    expect(resolveExecution.mock.calls[0]?.[4]).toBe(true);
    expect(
      await prepareConversationExecution(
        input,
        binding,
        resolve,
        { resolveExecution } as never,
        context,
      ),
    ).toBe(binding);
    expect(resolve).toHaveBeenCalledOnce();
    await expect(
      prepareConversationExecution(
        { ...input, executor: { source: "other", id: "team" } },
        binding,
        resolve,
        { resolveExecution } as never,
        context,
      ),
    ).rejects.toThrow("新建会话");
  });

  it("uses the conversation model for an opt-in provider and validates follow-up changes without replacing its saved tool policy", async () => {
    const saved = { ...selection, model: "provider-default" };
    const resolve = vi.fn(async () => ({
      owner: "any.provider",
      definition: {
        id: "selectable",
        name: "Selectable",
        kind: "agent" as const,
        revision: "1",
        modelPolicy: "conversation" as const,
        role: {
          id: "role",
          name: "Role",
          prompt: "Read",
          tools: ["read"],
          selection: saved,
        },
      },
    }));
    const resolveExecution = vi.fn(async (role) => ({
      prompt: role.prompt,
      toolIds: ["read"],
      selection: role.selection,
      limits: { maxSteps: 12 },
    }));
    const input = {
      projectId: "project",
      sessionId: "session",
      content: "Work",
      selection,
      executor: { source: "any.provider.source", id: "selectable" },
    } as StartRunInput;
    const binding = await prepareConversationExecution(
      input,
      undefined,
      resolve,
      { resolveExecution },
      context,
    );
    expect(binding?.modelPolicy).toBe("conversation");
    expect(binding?.execution.selection).toEqual(selection);
    expect((await resolve()).definition.role.selection).toEqual(saved);
    resolve.mockClear();
    const next = {
      ...selection,
      model: "other-model",
      reasoningEffort: "high" as const,
    };
    const updated = await prepareConversationExecution(
      { ...input, selection: next },
      binding,
      resolve,
      { resolveExecution },
      context,
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(updated?.execution).toEqual({
      ...binding!.execution,
      selection: next,
    });
    expect(binding?.execution.selection).toEqual(selection);
    resolveExecution.mockRejectedValueOnce(new Error("Unavailable model"));
    await expect(
      prepareConversationExecution(
        { ...input, selection: next },
        binding,
        resolve,
        { resolveExecution },
        context,
      ),
    ).rejects.toThrow("Unavailable model");
  });

  it.each(["example.alpha", "other.beta"])(
    "refreshes latest policy from %s without changing its in-flight snapshot",
    async (owner) => {
      let revision = "one";
      const resolve = vi.fn(async () => ({
        owner,
        definition: {
          id: "role",
          name: "Role",
          kind: "team" as const,
          revision,
          policyMode: "latest" as const,
          modelPolicy: "conversation" as const,
          role: {
            id: "primary",
            name: "Primary",
            prompt: revision,
            tools: [`tool-${revision}`],
          },
          members: [
            {
              id: "member",
              name: "Member",
              prompt: `member-${revision}`,
              tools: [`member-${revision}`],
            },
          ],
        },
      }));
      const resolveExecution = vi.fn(async (role, fallback) => ({
        prompt: role.prompt,
        toolIds: role.tools,
        selection: role.selection ?? fallback,
        limits: {},
      }));
      const input = {
        projectId: "project",
        sessionId: "session",
        content: "Work",
        selection,
        executor: { source: `${owner}.source`, id: "role" },
      } as StartRunInput;
      const first = await prepareConversationExecution(
        input,
        undefined,
        resolve,
        { resolveExecution },
        context,
      );
      revision = "two";
      const changedModel = { ...selection, model: "next-model" };
      const next = await prepareConversationExecution(
        { ...input, selection: changedModel },
        first,
        resolve,
        { resolveExecution },
        context,
      );
      expect(next).toMatchObject({
        revision: "two",
        policyMode: "latest",
        execution: {
          prompt: "two",
          toolIds: ["tool-two"],
          selection: changedModel,
        },
        members: [{ prompt: "member-two", tools: ["member-two"] }],
      });
      expect(first).toMatchObject({
        revision: "one",
        execution: { prompt: "one", toolIds: ["tool-one"], selection },
        members: [{ prompt: "member-one", tools: ["member-one"] }],
      });
      const { policyMode: _legacyMode, ...legacy } = first!;
      const adopted = await prepareConversationExecution(
        input,
        legacy,
        resolve,
        { resolveExecution },
        context,
      );
      expect(adopted).toMatchObject({ policyMode: "latest", revision: "two" });
      resolve.mockResolvedValueOnce({
        owner: "replacement",
        definition: (await resolve()).definition,
      });
      await expect(
        prepareConversationExecution(
          input,
          first,
          resolve,
          { resolveExecution },
          context,
        ),
      ).rejects.toThrow("ownership changed");
    },
  );
});
