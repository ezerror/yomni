import { expect, test, vi } from "vitest";
import { notificationExtension } from "../apps/desktop/src/main/plugins/notification-extension";
import { schedulingExtension } from "../apps/desktop/src/main/plugins/scheduling-extension";
import type { PluginRuntimeEntry } from "@modera/plugin-host";

function entry(permissions: string[]) {
  return {
    source: { manifest: { id: "test.plugin", permissions } },
    controller: new AbortController(),
  } as unknown as PluginRuntimeEntry;
}
test("notifications are permission-gated and recheck project enablement and cancellation", async () => {
  let enabled = true;
  const deliver = vi.fn(async () => ({} as import("@modera/contracts").NotificationRecord));
  const extension = notificationExtension(() => enabled, () => ({ publish: deliver, update: vi.fn() }));
  expect(extension.context!(entry([]))).toEqual({});
  const instance = entry(["notifications.show"]);
  const api = extension.context!(instance).notifications!;
  await expect(api.show({ title: "", body: "bad" })).rejects.toThrow();
  await api.show({ title: "Done", body: "Ready" }, { projectId: "p" });
  expect(deliver).toHaveBeenCalledTimes(1);
  enabled = false;
  await expect(api.show({ title: "Done", body: "Ready" })).rejects.toThrow(
    "unavailable",
  );
  enabled = true;
  instance.controller!.abort();
  await expect(api.show({ title: "Done", body: "Ready" })).rejects.toThrow();
});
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
  const api = extension.context!(entry(["runs.schedule"])).scheduling!;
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
  ).toThrow("unavailable");
  expect(backend.start).toHaveBeenCalledTimes(1);
});
