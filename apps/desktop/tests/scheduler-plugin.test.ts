import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parse } from "yaml";
import type { RunId } from "@anypal/contracts";
import { AgentPluginRuntime, ToolRegistry } from "@anypal/agent-host";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { schedulingExtension } from "../src/main/plugins/scheduling-extension";
import type { ScheduledRunHostApi } from "../src/main/services/scheduled-run-host";

it("ships the scheduler as a default built-in host workbench and dispatches task-owned runs", async () => {
  const defaults = parse(
    await readFile(new URL("../config/default.yml", import.meta.url), "utf8"),
  );
  expect(defaults.profiles.default.plugins["pal.scheduler"]).toEqual({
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
      (item: { id: string }) => item.id === "pal.scheduler",
    ),
  ).toEqual([
    {
      id: "pal.scheduler",
      directory: "scheduler",
      repository: "ezerror/pal",
      sourceDirectory: "plugins/scheduler",
    },
  ]);
  const directory = fileURLToPath(
    new URL("../../../plugins/scheduler", import.meta.url),
  );
  // Build outside Vite's module transform worker, as the installed plugin CLI does.
  execFileSync(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          "../../../packages/plugin-build/dist/build.mjs",
          import.meta.url,
        ),
      ),
      ".",
    ],
    {
      cwd: directory,
      windowsHide: true,
      stdio: "pipe",
    },
  );
  const source = await localPluginSource(directory);
  expect(source.manifest.frontends).toBeUndefined();
  expect(source.manifest.hostRenderers?.scheduler?.entry).toBe("main.js");
  const storage = await mkdtemp(join(tmpdir(), "pal-builtin-scheduler-"));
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
  const start = vi.fn<ScheduledRunHostApi["start"]>(async () => ({
    runId: "run" as RunId,
  }));
  const host: ScheduledRunHostApi = {
    target: async (projectId, sessionId, selection) => ({
      projectId,
      sessionId,
      selection,
    }),
    options: async () => ({ conversations: [], models: [] }),
    capture: async () => target,
    prepare,
    start,
    inspect: async () => ({ busy: true, outcome: "running" }),
  };
  const tools = new ToolRegistry();
  let runtime: AgentPluginRuntime;
  runtime = new AgentPluginRuntime(
    tools,
    () => true,
    async (id) => {
      const path = join(storage, id);
      await mkdir(path);
      return path;
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [
      schedulingExtension(
        (owner, project) => runtime.available(owner),
        (owner, project) => runtime.lifetime(owner).signal,
        () => host,
      ),
    ],
  );
  try {
    runtime.add(source);
    await runtime.reconcile(new Set(["pal.scheduler"]));
    expect(runtime.list()[0]).toMatchObject({ state: "active" });
    expect(tools.get("schedule_manage")).toBeDefined();
    const view = await runtime.ui.request(
      {
        id: "pal.scheduler.workbench",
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
        owner: "pal.scheduler",
        conversationMode: "native",
      }),
    );
    expect(start).toHaveBeenCalledWith(
      "pal.scheduler",
      target,
      "Summarize progress",
      expect.any(AbortSignal),
      undefined,
    );
    await runtime.reconcile(new Set());
    expect(start.mock.calls[0]![3].aborted).toBe(true);
    expect(tools.get("schedule_manage")).toBeUndefined();
  } finally {
    await runtime.close();
    await rm(storage, { recursive: true, force: true });
  }
}, 60000);
