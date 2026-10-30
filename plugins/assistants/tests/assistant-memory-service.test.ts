import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AssistantMemoryService,
  type AssistantMemoryPorts,
} from "../src/assistant-memory-service";

const instances: AssistantMemoryService[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((instance) => instance.dispose()));
});
async function fixture(model?: AssistantMemoryPorts["model"]) {
  const directory = await mkdtemp(join(tmpdir(), "pal-memory-schedule-"));
  let now = "2026-10-30T08:00:00.000Z";
  const ports = {
    runtimeDirectory: resolve("runtime"),
    now: () => now,
    ...(model ? { model } : {}),
  };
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
  it("removes a live SQLite memory domain and can reopen it empty without affecting another assistant", async () => {
    const { directory, service } = await fixture();
    await service.upsert("one", { text: "First assistant preference" });
    await service.upsert("two", { text: "Second assistant preference" });
    const location = join(
      directory,
      "octop",
      createHash("sha256").update("one").digest("hex"),
    );
    await service.remove("one");
    await expect(
      readFile(join(location, "memory.sqlite")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await service.list("one")).toEqual([]);
    expect(await service.list("two")).toEqual([
      expect.objectContaining({ text: "Second assistant preference" }),
    ]);
  }, 15000);
  it("reports a safe model failure, retains evidence, and clears the failure after a successful retry", async () => {
    let failed = true;
    const { directory, service } = await fixture(async () => {
      if (failed)
        throw new Error("HTTP 401: API key private-key; private source text");
      return JSON.stringify({ candidates: [], episodes: [] });
    });
    await service.request("one", "settings_save", {
      automatic: false,
      maxRetries: 0,
    });
    await service.capture("one", {
      runId: "failure-run",
      sessionId: "chat",
      user: "A source to remember",
      assistant: "Okay",
    });
    expect(await service.extract("one")).toMatchObject({ failed: true });
    expect(await service.request("one", "status")).toMatchObject({
      failed: true,
      failure: { reason: "credentials", httpStatus: 401 },
    });
    const errorFile = join(
      directory,
      "octop",
      createHash("sha256").update("one").digest("hex"),
      "last-model-failure.json",
    );
    const diagnostic = await readFile(errorFile, "utf8");
    expect(diagnostic).toContain("credentials");
    expect(diagnostic).not.toContain("private-key");
    expect(diagnostic).not.toContain("private source");
    expect(await service.request("one", "stats_counts")).toMatchObject({
      raw_events: 2,
    });
    failed = false;
    expect(await service.extract("one")).toMatchObject({ failed: false });
    expect(await service.request("one", "status")).toMatchObject({
      failed: false,
    });
    expect(await service.request("one", "status")).not.toHaveProperty(
      "failure",
    );
    await expect(readFile(errorFile, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await service.request("one", "stats_counts")).toMatchObject({
      raw_events: 2,
    });
  }, 15000);
  it("persists validated model settings and retains legacy settings per assistant", async () => {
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
    await reopened.request("one", "settings_save", { automatic: false });
    expect(await reopened.settings("one")).toMatchObject({
      automatic: false,
      proactive: {
        enabled: true,
        activeStart: "22:00",
        activeEnd: "06:00",
        minIntervalHours: 2,
        maxIntervalHours: 12,
      },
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
    await service.dispose();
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
  it.each(["reenable", "restart"] as const)(
    "cancels extraction without a model failure and resumes automatically after %s",
    async (lifecycle) => {
      let started!: () => void;
      const modelStarted = new Promise<void>((done) => {
        started = done;
      });
      let modelCalls = 0;
      const { directory, ports, service, advance } = await fixture(
        async (_id, _request, _settings, signal) => {
          modelCalls++;
          if (modelCalls === 1) {
            started();
            return new Promise<string>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), {
                once: true,
              });
            });
          }
          return JSON.stringify({ candidates: [], episodes: [] });
        },
      );
      await service.request("one", "settings_save", { maxRetries: 0 });
      await service.capture("one", {
        runId: "interrupted-run",
        sessionId: "chat",
        user: "Keep this conversation after memory resumes",
        assistant: "Okay",
      });
      advance();
      await service.tick();
      await modelStarted;
      const interrupted = service.extract("one");
      let resumed = service;
      if (lifecycle === "reenable") {
        service.setEnabled("one", false);
        service.setEnabled("one", true);
      } else {
        await service.dispose();
        resumed = new AssistantMemoryService(directory, ports);
        instances.push(resumed);
        await resumed.register("one");
        resumed.setEnabled("one", true);
      }
      expect(await interrupted).toMatchObject({
        failed: false,
        cancelled: true,
      });
      expect(await resumed.request("one", "status")).toEqual({
        extracting: false,
        pending: true,
        failed: false,
      });
      const errorFile = join(
        directory,
        "octop",
        createHash("sha256").update("one").digest("hex"),
        "last-model-failure.json",
      );
      await expect(readFile(errorFile, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await resumed.tick();
      await expect
        .poll(() => resumed.request("one", "status"), { timeout: 5000 })
        .toEqual({ extracting: false, pending: false, failed: false });
      expect(modelCalls).toBeGreaterThan(1);
      expect(await resumed.request("one", "stats_counts")).toMatchObject({
        raw_events: 2,
      });
    },
    15000,
  );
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
