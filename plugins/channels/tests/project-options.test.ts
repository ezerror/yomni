import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginContext } from "@yomni/contracts";
import { expect, it, vi } from "vitest";
import { activate, deactivate } from "../src/index";

it("reads both selectors from one fresh, project-scoped run catalog per render", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-channel-catalog-"));
  const controller = new AbortController();
  const projects = ["first", "removed", "second"];
  const signals = new Map(
    projects.map((id) => [id, new AbortController().signal]),
  );
  let revision = 1;
  const call = vi.fn(async (op, _, { projectId, signal }) => {
    if (op !== "options" || signal !== signals.get(projectId))
      throw new Error("Wrong scope");
    if (projectId === "removed") throw new Error("Project unavailable");
    return {
      models: [{ profileId: projectId, models: ["model" + revision] }],
      ...(projectId === "second"
        ? { executors: { items: [{ id: "executor" + revision }] } }
        : {}),
    };
  });
  const host = {
    storagePath: directory,
    localData: { protect: vi.fn(), unprotect: vi.fn() },
    signal: controller.signal,
    resources: {
      signal: ({ projectId }: { projectId: string }) => signals.get(projectId),
    },
    services: {
      projects: {
        call: async () => ({ items: projects.map((id) => ({ id, name: id })) }),
      },
      conversations: {},
      interactions: {},
      runs: { call },
    },
  } as unknown as PluginContext;
  try {
    const plugin = await activate(host);
    const page = plugin!.renderers![0]!;
    for (; revision <= 2; revision++) {
      call.mockClear();
      const view = await page.render!(
        { id: page.id, locale: "en", projectId: "second", sessionId: "" },
        {
          projectId: "second",
          sessionId: "",
          runId: "test",
          signal: controller.signal,
        },
      );
      expect(call.mock.calls.map((args) => args[2].projectId)).toEqual(
        projects,
      );
      const models = (id: string) => [
        { profileId: id, models: ["model" + revision] },
      ];
      expect(view.data).toMatchObject({
        models: models("second"),
        currentProjectId: "second",
        modelsByProject: { first: models("first"), second: models("second") },
        executorsByProject: {
          first: [],
          second: [{ id: "executor" + revision }],
        },
      });
      expect(view.data).not.toHaveProperty("modelsByProject.removed");
      expect(view.data).not.toHaveProperty("executorsByProject.removed");
    }
  } finally {
    controller.abort();
    await deactivate();
    await rm(directory, { recursive: true, force: true });
  }
});
