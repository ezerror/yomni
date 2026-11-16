import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePluginManifest, type PluginSource } from "@yomni/plugin-host";
import {
  CONVERSATION_RUNS_CONTRACT,
  CONVERSATION_INTERACTIONS_CONTRACT,
  RUN_QUESTIONS_CONTRACT,
  type PluginContext,
  type ServiceHandle,
} from "@yomni/contracts";
import { createRunOwnerFixture } from "../../../tools/test-fixtures/run-owner";
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

function channel() {
  let context!: PluginContext;
  const source: PluginSource = {
    manifest: parsePluginManifest({
      id: "example.channel",
      name: "Channel",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: ["yomni.runs.execute", "yomni.runs.read", "yomni.runs.interact"],
      consumes: {
        runs: { ...CONVERSATION_RUNS_CONTRACT, autoBind: true },
        interactions: { ...CONVERSATION_INTERACTIONS_CONTRACT, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        context = host;
      },
    }),
  };
  return {
    source,
    get context() {
      return context;
    },
    get runs() {
      return context.services!.runs!;
    },
    get interactions() {
      return context.services!.interactions!;
    },
  };
}
async function conversation(
  h: Awaited<ReturnType<typeof createRunOwnerFixture>>,
) {
  const item = await h.workflow.create(undefined),
    resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(item.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  return item.id;
}

it("owns projectless channel submissions, durable replays and caller lifetime through the real run owner", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-input-runtime-"));
  folders.push(root);
  const c = channel(),
    h = await createRunOwnerFixture({ root, block: true, sources: [c.source] });
  const sessionId = await conversation(h),
    scope = { sessionId };
  const input = {
    sessionId,
    content: "External message",
    selection: h.selection,
    idempotencyKey: "message-1",
  };
  let result!: { runId: string };
  try {
    expect(await c.runs.call("options", {}, scope)).toMatchObject({
      models: [{ profileId: h.selection.profileId }],
    });
    await expect(
      c.context.withCallPolicy!({ readOnly: true }, () =>
        c.runs.call("start", input, scope),
      ),
    ).rejects.toThrow(/authorized/);
    await expect(
      c.context.withCallPolicy!({ permissionBudget: [] }, () =>
        c.runs.call("start", input, scope),
      ),
    ).rejects.toThrow(/authorized/);
    const call = new AbortController();
    const results = await Promise.all([
      c.context.withCallPolicy!(
        { permissionBudget: ["yomni.runs.execute", "example.custom.permission"] },
        () => c.runs.call("start", input, { ...scope, signal: call.signal }),
      ),
      c.runs.call("start", input, scope),
    ]);
    result = results[0] as { runId: string };
    expect(results[1]).toEqual(result);
    await h.entered;
    call.abort();
    expect((await h.workflow.get(sessionId))?.projectId).toBeUndefined();
    await expect
      .poll(
        async () =>
          (
            (await c.runs.call(
              "snapshot",
              { sessionId, runId: result.runId },
              scope,
            )) as { status: string }
          ).status,
      )
      .toBe("running");
    expect(h.calls.filter((value) => value === "model")).toHaveLength(1);
    const old = c.runs;
    h.selected.delete("example.channel");
    await h.runtime.reconcile(h.selected);
    await expect
      .poll(async () => (await h.workflow.get(sessionId))?.run?.status)
      .toBe("cancelled");
    await expect(old.call("snapshot", { sessionId }, scope)).rejects.toThrow();
  } finally {
    await h.close();
  }
  const reopened = channel(),
    restarted = await createRunOwnerFixture({
      root,
      sources: [reopened.source],
    });
  try {
    expect(await reopened.runs.call("start", input, scope)).toEqual(result);
    expect(restarted.calls).not.toContain("model");
    expect(
      await reopened.runs.call("snapshot", { sessionId }, scope),
    ).toMatchObject({ runId: result.runId, status: "cancelled" });
  } finally {
    await restarted.close();
  }
});

it("finds a late ordinary question provider and relays only the submitted run's interaction", async () => {
  const c = channel(),
    h = await createRunOwnerFixture({ block: true, sources: [c.source] });
  const responded = vi.fn();
  let pinned!: ServiceHandle;
  try {
    const sessionId = await conversation(h),
      scope = { sessionId };
    const { runId } = (await c.runs.call(
      "start",
      {
        sessionId,
        content: "Question",
        selection: h.selection,
        idempotencyKey: "question-1",
      },
      scope,
    )) as { runId: string };
    await h.entered;
    expect(
      await c.interactions.call("list", { sessionId, runId }, scope),
    ).toEqual([]);
    h.runtime.add({
      manifest: parsePluginManifest({
        id: "example.questions",
        name: "Questions",
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        declarations: {},
        permissions: ["yomni.runs.interact"],
        provides: { "example.questions.pending": RUN_QUESTIONS_CONTRACT },
      }),
      load: async () => ({
        activate: async () => ({
          services: {
            "example.questions.pending": {
              ...RUN_QUESTIONS_CONTRACT,
              methods: {
                list: {
                  requiredPermissions: ["yomni.runs.interact"],
                  call: (_input, context) => {
                    expect(context.caller).toBe("yomni.runs");
                    expect(context.projectId).toBeUndefined();
                    expect(context.sessionId).toBe(sessionId);
                    return [
                      {
                        id: "question",
                        kind: "question",
                        title: "Choose",
                        choices: [{ id: "yes", title: "Yes" }],
                      },
                    ];
                  },
                },
                respond: {
                  requiredPermissions: ["yomni.runs.interact"],
                  call: responded,
                },
              },
            },
          },
        }),
      }),
    });
    h.selected.add("example.questions");
    await h.runtime.reconcile(h.selected);
    expect(
      await c.interactions.call("list", { sessionId, runId }, scope),
    ).toMatchObject([{ id: "question" }]);
    await c.interactions.call(
      "respond",
      { sessionId, runId, id: "question", value: "yes" },
      scope,
    );
    expect(responded).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, runId, value: "yes" }),
      expect.objectContaining({ caller: "yomni.runs", sessionId }),
    );
    pinned = h.runtime.serviceHandle("yomni.runs", "questions");
    h.selected.delete("example.questions");
    await h.runtime.reconcile(h.selected);
    expect(
      await c.interactions.call("list", { sessionId, runId }, scope),
    ).toEqual([]);
    await expect(
      pinned.call("list", { sessionId, runId }, scope),
    ).rejects.toThrow();
    expect((await h.workflow.get(sessionId))?.run?.status).toBe("running");
    await c.runs.call("stop", { sessionId, runId }, scope);
    await expect
      .poll(async () => (await h.workflow.get(sessionId))?.run?.status)
      .toBe("cancelled");
  } finally {
    await h.close();
  }
});
