import { expect, test, vi } from "vitest";
import type { PluginUiContribution } from "@anypal/contracts";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

const request = {
  id: "example.canvas.home",
  projectId: "p",
  sessionId: "",
  locale: "en",
};
const input = {
  workspaceKey: "canvas",
  roleId: "worker",
  content: "Implement the selected task",
  selection: {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium" as const,
  },
};

function fixture() {
  let available = true,
    starts = 0;
  const controller = new AbortController();
  const context = {
    projectId: "p",
    sessionId: "",
    runId: "ui",
    signal: controller.signal,
  };
  const contribution: PluginUiContribution = {
    id: request.id,
    slot: "pal.ui.workbench",
    hostRenderer: "home",
    workbench: { title: "Canvas" },
    conversationView: {
      title: "Canvas",
      placement: "workbench",
      roleTasks: true,
    },
    requiredPermissions: [
      "pal.history.read",
      "pal.storage.read",
      "pal.storage.write",
      "pal.runs.schedule",
      "pal.runs.delegate",
    ],
    render: async () => ({
      title: "Canvas",
      children: [],
      conversationView: { workspaceKey: "canvas", hasContent: false },
    }),
    roleTasks: {
      catalog: async () => [
        { id: "worker", name: "Worker", description: "Implementation" },
      ],
      start: async (selected) => {
        expect(selected).toEqual(input);
        starts++;
        return {
          sessionId: "native-session",
          runId: "native-run",
          messageId: "native-question",
        };
      },
    },
  };
  const registry = new UiRegistry(() => available);
  registry.register("example.canvas", contribution, controller.signal);
  return {
    registry,
    contribution,
    context,
    controller,
    revoke: () => {
      available = false;
    },
    starts: () => starts,
  };
}

test("authorized role hooks expose only metadata and return the native startup receipt", async () => {
  const f = fixture();
  try {
    expect(f.registry.list("p")[0]?.conversationView?.roleTasks).toBe(true);
    expect(f.registry.list("p")[0]).not.toHaveProperty("roleTasks");
    expect(await f.registry.roleTaskCatalog(request, f.context)).toEqual([
      { id: "worker", name: "Worker", description: "Implementation" },
    ]);
    expect(await f.registry.startRoleTask(request, input, f.context)).toEqual({
      sessionId: "native-session",
      runId: "native-run",
      messageId: "native-question",
    });
    expect(f.starts()).toBe(1);
  } finally {
    f.controller.abort();
  }
});

test("native role inputs preserve attachments and CLI reasoning while rejecting duplicate attachments", async () => {
  const f = fixture();
  try {
    const selected = {
      ...input,
      selection: {
        ...input.selection,
        model: "m".repeat(300),
        cliReasoning: "high",
      },
      attachmentIds: ["12222222-2222-4222-8222-222222222222"],
    };
    const start = vi.fn(async (_input: typeof selected) => ({
      sessionId: "s",
      runId: "r",
      messageId: "u",
    }));
    const registry = new UiRegistry(() => true);
    registry.register(
      "example.canvas",
      { ...f.contribution, roleTasks: { ...f.contribution.roleTasks!, start } },
      f.controller.signal,
    );
    await registry.startRoleTask(request, selected, f.context);
    expect(start.mock.calls[0]?.[0]).toEqual(selected);
    await expect(
      registry.startRoleTask(
        request,
        {
          ...selected,
          attachmentIds: [...selected.attachmentIds, ...selected.attachmentIds],
        },
        f.context,
      ),
    ).rejects.toThrow();
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    f.controller.abort();
  }
});

test("role hooks preserve compiled original input and reject half-specified envelopes", async () => {
  const f = fixture();
  try {
    const selected = {
      ...input,
      content: "Question\n\n[Context: parent]\nEvidence",
      contextMode: "compiled" as const,
      contextInput: "Question\n",
    };
    const start = vi.fn(async (_input: typeof selected) => ({
      sessionId: "s",
      runId: "r",
      messageId: "u",
    }));
    const registry = new UiRegistry(() => true);
    registry.register(
      "example.canvas",
      { ...f.contribution, roleTasks: { ...f.contribution.roleTasks!, start } },
      f.controller.signal,
    );
    await registry.startRoleTask(request, selected, f.context);
    expect(start.mock.calls[0]?.[0]).toEqual(selected);
    await expect(
      registry.startRoleTask(
        request,
        { ...input, contextMode: "compiled" },
        f.context,
      ),
    ).rejects.toThrow("original input required");
    await expect(
      registry.startRoleTask(
        request,
        { ...input, contextInput: "Question" },
        f.context,
      ),
    ).rejects.toThrow("original input required");
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    f.controller.abort();
  }
});

test("role launch rejects stale canvas, missing role, forged policies and nonfresh scope", async () => {
  const f = fixture();
  try {
    await expect(
      f.registry.startRoleTask(
        request,
        { ...input, workspaceKey: "another" },
        f.context,
      ),
    ).rejects.toThrow("canvas changed");
    await expect(
      f.registry.startRoleTask(
        request,
        { ...input, roleId: "disabled" },
        f.context,
      ),
    ).rejects.toThrow("role unavailable");
    await expect(
      f.registry.startRoleTask(
        request,
        { ...input, owner: "another", tools: ["write"] } as typeof input,
        f.context,
      ),
    ).rejects.toThrow();
    await expect(
      f.registry.startRoleTask(
        { ...request, sessionId: "existing" },
        input,
        f.context,
      ),
    ).rejects.toThrow("fresh");
    await expect(
      f.registry.startRoleTask(request, input, {
        ...f.context,
        projectId: "other",
      }),
    ).rejects.toThrow("project-scoped");
    f.revoke();
    await expect(
      f.registry.startRoleTask(request, input, f.context),
    ).rejects.toThrow("unavailable");
    expect(f.starts()).toBe(0);
  } finally {
    f.controller.abort();
  }
});

test("role task declarations require native placement, hooks and explicit grants", () => {
  const f = fixture();
  try {
    for (const invalid of [
      {
        ...f.contribution,
        conversationView: {
          ...f.contribution.conversationView!,
          placement: "conversation" as const,
        },
      },
      {
        ...f.contribution,
        requiredPermissions: [
          "pal.history.read" as const,
          "pal.storage.read" as const,
          "pal.storage.write" as const,
        ],
      },
      {
        ...f.contribution,
        roleTasks: { catalog: f.contribution.roleTasks!.catalog },
      },
    ])
      expect(() =>
        new UiRegistry(() => true).register(
          "example.canvas",
          invalid as PluginUiContribution,
          f.controller.signal,
        ),
      ).toThrow("Role tasks");
  } finally {
    f.controller.abort();
  }
});

test("revoking the contribution during catalog resolution prevents role startup", async () => {
  const f = fixture();
  let available = true;
  const registry = new UiRegistry(() => available);
  const replacement = {
    ...f.contribution,
    roleTasks: {
      ...f.contribution.roleTasks!,
      catalog: async () => {
        available = false;
        return [
          { id: "worker", name: "Worker", description: "Implementation" },
        ];
      },
    },
  };
  try {
    registry.register("example.canvas", replacement, f.controller.signal);
    await expect(
      registry.startRoleTask(request, input, f.context),
    ).rejects.toThrow("unavailable");
    expect(f.starts()).toBe(0);
  } finally {
    f.controller.abort();
  }
});
