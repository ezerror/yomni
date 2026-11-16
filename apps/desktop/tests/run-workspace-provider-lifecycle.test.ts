import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ModelAdapter, ModelRequest } from "@yomni/contracts";
import { PluginRuntime } from "@yomni/plugin-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import {
  builtSource,
  createRunOwnerFixture,
} from "../../../tools/test-fixtures/run-owner";

it("keeps a bound run alive while its optional workspace coordinator restarts and ensures the next workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-run-workspace-provider-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  const runs = await builtSource("runs");
  // Exercise the current declaration with the unchanged, already prepared CJS implementation.
  runtime.add({
    ...runs,
    manifest: readPluginManifest(
      new URL("../../../plugins/runs/", import.meta.url),
    ),
  });
  const requests: ModelRequest[] = [];
  let releaseFirst = () => {};
  const adapter: ModelAdapter = {
    async *stream(request) {
      requests.push(request);
      yield { type: "text-delta", text: "Workspace lifecycle reply" };
      if (requests.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
          if (request.signal.aborted) resolve();
          else
            request.signal.addEventListener("abort", () => resolve(), {
              once: true,
            });
        });
      }
      request.signal.throwIfAborted();
      yield { type: "completed" };
    },
  };
  let fixture: Awaited<ReturnType<typeof createRunOwnerFixture>> | undefined;
  try {
    fixture = await createRunOwnerFixture({
      root,
      runtime,
      adapter,
      sources: [await builtSource("conversation-workspaces")],
    });
    const f = fixture;
    const generation = (id: string) =>
      f.consumer.catalog!.list().find((entry) => entry.manifest.id === id)!
        .generation;
    const runsGeneration = generation("yomni.runs");
    const coordinatorGeneration = generation("yomni.app-workspaces");
    const conversation = await f.workflow.create(undefined);
    const resource = await f.resources.allocate();
    await f.workflow.setWorkspaceBinding(conversation.id, undefined, {
      resourceId: resource.id,
      path: resource.path,
    });
    const started = await f.client.start({
      sessionId: conversation.id,
      content: "Keep using the bound working directory",
      selection: f.selection,
    });
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]!.workspacePath).toBe(resource.path);

    const assertOriginalRun = async () => {
      expect(generation("yomni.runs")).toBe(runsGeneration);
      expect(requests[0]!.signal.aborted).toBe(false);
      expect(await f.client.isSessionBusy(conversation.id)).toBe(true);
      expect((await f.workflow.get(conversation.id))?.run).toMatchObject({
        runId: started.runId,
        status: "running",
      });
    };
    f.selected.delete("yomni.app-workspaces");
    await runtime.reconcile(f.selected);
    expect(runtime.available("yomni.app-workspaces")).toBe(false);
    await assertOriginalRun();

    f.selected.add("yomni.app-workspaces");
    await runtime.reconcile(f.selected);
    expect(runtime.available("yomni.app-workspaces")).toBe(true);
    expect(generation("yomni.app-workspaces")).toBeGreaterThan(
      coordinatorGeneration,
    );
    await assertOriginalRun();

    const next = await f.workflow.create(undefined);
    expect(next.workspaceBinding).toBeUndefined();
    await f.client.start({
      sessionId: next.id,
      content: "Prepare a working directory for this new conversation",
      selection: f.selection,
    });
    await expect
      .poll(async () => (await f.workflow.get(next.id))?.run?.status)
      .toBe("completed");
    const binding = (await f.workflow.get(next.id))!.workspaceBinding!;
    expect(binding.resourceId).toBeTruthy();
    expect(binding.resourceId).not.toBe(resource.id);
    expect((await stat(binding.path)).isDirectory()).toBe(true);
    expect(requests[1]!.workspacePath).toBe(binding.path);
    expect(
      await f.resources.resolve(binding.resourceId, { sessionId: next.id }),
    ).toMatchObject({ id: binding.resourceId, path: binding.path });
    await assertOriginalRun();

    releaseFirst();
    await expect
      .poll(async () => (await f.workflow.get(conversation.id))?.run?.status)
      .toBe("completed");
    const completed = await f.workflow.get(conversation.id);
    expect(completed?.run?.runId).toBe(started.runId);
    expect(completed?.workspaceBinding?.resourceId).toBe(resource.id);
    expect(completed?.messages).toContainEqual(
      expect.objectContaining({
        role: "assistant",
        content: "Workspace lifecycle reply",
      }),
    );
    expect(requests).toHaveLength(2);
    expect(generation("yomni.runs")).toBe(runsGeneration);
  } finally {
    releaseFirst();
    if (fixture) await fixture.close();
    else await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
