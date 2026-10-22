import { expect, test, vi } from "vitest";
import { schedulingExtension } from "../apps/desktop/src/main/plugins/scheduling-extension";
import type { PluginRuntimeEntry } from "@modera/plugin-host";

function entry(permissions: string[]) {
  return {
    source: { manifest: { id: "test.plugin", permissions } },
    controller: new AbortController(),
  } as unknown as PluginRuntimeEntry;
}
test("scheduling is permission-gated and revokes retained handles", async () => {
  let enabled = true;
  const backend = {
    inspect: vi.fn(async () => ({ busy: false, outcome: "unknown" as const })),
    capture: vi.fn(),
    start: vi.fn(async () => ({ runId: "r" as any })),
  };
  const extension = schedulingExtension(
    () => enabled,
    () => backend,
  );
  expect(extension.context!(entry([]))).toEqual({});
  const api = extension.context!(entry(["pal.runs.schedule"])).scheduling!;
  expect(api.startRole).toBeUndefined();
  expect(api.stop).toBeUndefined();
  expect(api.result).toBeUndefined();
  const target = {
    projectId: "p",
    sessionId: "s",
    selection: {
      profileId: "m",
      model: "test",
      reasoningEffort: "medium" as const,
    },
  };
  await api.start(target, "Check", new AbortController().signal);
  enabled = false;
  expect(() =>
    api.start(target, "Check", new AbortController().signal),
  ).toThrow("尚未启用定时任务插件");
  expect(backend.start).toHaveBeenCalledTimes(1);
});
