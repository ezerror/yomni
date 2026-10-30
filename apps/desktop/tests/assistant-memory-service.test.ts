import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AssistantMemoryService } from "../src/main/services/assistant-memory-service";

const instances: AssistantMemoryService[] = [];
afterEach(() => {
  for (const instance of instances.splice(0)) instance.dispose();
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "pal-memory-schedule-"));
  let now = "2026-10-30T08:00:00.000Z";
  const ports = { runtimeDirectory: resolve("memory-runtime"), now: () => now };
  const service = new AssistantMemoryService(directory, ports);
  instances.push(service);
  return {
    directory,
    ports,
    service,
    advance: () => {
      now = "2026-10-30T09:00:00.000Z";
    },
  };
}

describe("AssistantMemoryService scheduling and maintenance", () => {
  it("persists validated model and proactive settings per assistant", async () => {
    const { directory, ports, service } = await fixture();
    await service.request("one", "settings_save", {
      maxTokens: 0,
      thinking: "off",
      extraBody: { temperature: 0.1 },
      proactive: {
        enabled: true,
        activeStart: "22:00",
        activeEnd: "06:00",
        minIntervalHours: 2,
        maxIntervalHours: 12,
      },
    });
    const reopened = new AssistantMemoryService(directory, ports);
    instances.push(reopened);
    expect(await reopened.settings("one")).toMatchObject({
      maxTokens: 0,
      thinking: "off",
      extraBody: { temperature: 0.1 },
      proactive: { enabled: true, activeStart: "22:00" },
    });
    expect(await reopened.settings("two")).toMatchObject({
      thinking: "auto",
      proactive: { enabled: false },
    });
    for (const input of [
      { maxTokens: -1 },
      { thinking: "invalid" },
      { extraBody: [] },
      { proactive: { activeStart: "99:99" } },
    ]) {
      await expect(
        service.request("one", "settings_save", input),
      ).rejects.toThrow();
    }
  });
  it("recovers pending extraction after restart and keeps disabled assistants stopped", async () => {
    const { directory, ports, service, advance } = await fixture();
    await service.capture("one", {
      runId: "run",
      sessionId: "chat",
      user: "Keep this",
      assistant: "Okay",
    });
    service.dispose();
    const reopened = new AssistantMemoryService(directory, ports);
    instances.push(reopened);
    await reopened.register("one");
    reopened.setEnabled("one", false);
    advance();
    await reopened.tick();
    expect(await reopened.request("one", "status")).toEqual({
      pending: true,
      extracting: false,
      failed: false,
    });
    await reopened.forgetSession("one", "chat");
    expect(await reopened.request("one", "status")).toMatchObject({
      pending: false,
    });
    expect(await reopened.request("one", "stats_counts")).toMatchObject({
      raw_events: 0,
    });
  });
  it("serializes restoration with concurrent readers and preserves the snapshot", async () => {
    const { service } = await fixture();
    await service.upsert("one", { text: "Original memory" });
    const backup = await service.request<{ id: string }>(
      "one",
      "storage_backup",
    );
    await service.upsert("one", { text: "Later memory" });
    const restoring = service.request("one", "storage_restore", {
      id: backup.id,
    });
    const reading = service.list("one");
    await restoring;
    expect((await reading).map((item) => item.text)).toEqual([
      "Original memory",
    ]);
    expect(await service.request("one", "storage_check")).toMatchObject({
      integrity: "ok",
    });
  });
});
