import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { OctopMemoryWorker } from "../src/octop-memory-worker";
import {
  AssistantMemoryService,
  type AssistantMemoryPorts,
} from "../src/assistant-memory-service";

const instances: AssistantMemoryService[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((instance) => instance.dispose()));
});
async function fixture(model?: AssistantMemoryPorts["model"]) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-memory-schedule-"));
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
    advance: (value = "2026-10-30T09:00:00.000Z") => {
      now = value;
    },
  };
}

describe("AssistantMemoryService scheduling and maintenance", () => {
  it("recovers scheduling after a committed capture loses its pending record without postponing it or repeating successful extraction", async () => {
    let modelCalls = 0;
    const { directory, service, advance } = await fixture(async () => {
      modelCalls++;
      return JSON.stringify({ candidates: [], episodes: [] });
    });
    const namespace = createHash("sha256").update("one").digest("hex");
    const location = join(directory, "octop", namespace);
    const worker = new OctopMemoryWorker(
      resolve(
        "runtime/python/python",
        process.platform === "win32" ? "python.exe" : "bin/python3",
      ),
      resolve("runtime/worker.py"),
      join(location, "memory.sqlite"),
      `yomni_${namespace.slice(0, 24)}`,
      join(location, "workspace"),
      async () => {
        throw new Error("Capturing evidence must not invoke a model");
      },
    );
    const turn = {
      runId: "committed-capture",
      sessionId: "chat",
      user: "Evidence committed before the host received its reply",
      assistant: "Okay",
    };
    try {
      await worker.request("capture_turn", turn);
    } finally {
      worker.close();
      await worker.waitForClose();
    }
    await service.register("one");
    expect(await service.request("one", "status")).toMatchObject({
      pending: false,
    });
    await service.capture("one", turn);
    expect(await service.request("one", "status")).toMatchObject({
      pending: true,
    });
    const pendingFile = join(location, "pending.json");
    const original = JSON.parse(await readFile(pendingFile, "utf8"));
    advance();
    await service.capture("one", turn);
    expect(JSON.parse(await readFile(pendingFile, "utf8"))).toEqual(original);
    await service.tick();
    await expect
      .poll(() => service.request("one", "status"), { timeout: 5000 })
      .toEqual({ extracting: false, pending: false, failed: false });
    expect(modelCalls).toBeGreaterThan(0);
    const completedCalls = modelCalls;
    await service.capture("one", turn);
    advance("2026-10-30T10:00:00.000Z");
    await service.tick();
    await expect
      .poll(() => service.request("one", "status"), { timeout: 5000 })
      .toEqual({ extracting: false, pending: false, failed: false });
    expect(modelCalls).toBe(completedCalls);
    expect(await service.request("one", "stats_counts")).toMatchObject({
      raw_events: 2,
    });
  }, 15000);
  it("cancels extraction after five seconds without a model failure and permits retry", async () => {
    let started!: () => void;
    const modelStarted = new Promise<void>((done) => {
      started = done;
    });
    let blocked = true;
    let modelAborted = false;
    const { service } = await fixture(
      async (_id, _request, _settings, signal) => {
        if (!blocked) return JSON.stringify({ candidates: [], episodes: [] });
        started();
        return new Promise<string>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              modelAborted = true;
              reject(signal.reason);
            },
            { once: true },
          );
        });
      },
    );
    await service.capture("one", {
      runId: "slow-run",
      sessionId: "chat",
      user: "Retain this evidence",
      assistant: "Okay",
    });
    const controller = new AbortController();
    const extracting = service.request("one", "extract", {}, controller.signal);
    await modelStarted;
    await delay(5100);
    controller.abort();
    expect(await extracting).toMatchObject({ cancelled: true, failed: false });
    expect(modelAborted).toBe(true);
    expect(await service.request("one", "status")).toEqual({
      extracting: false,
      pending: true,
      failed: false,
    });
    blocked = false;
    expect(await service.request("one", "extract")).toMatchObject({
      failed: false,
    });
    expect(await service.request("one", "status")).toEqual({
      extracting: false,
      pending: false,
      failed: false,
    });
  }, 20000);
  it.each(["reconcile_documents", "entity_page_regenerate"] as const)(
    "cancels background %s while foreground reads remain available and permits retry",
    async (operation) => {
      let started!: () => void;
      const modelStarted = new Promise<void>((done) => {
        started = done;
      });
      let blocked = true;
      const { service } = await fixture(
        async (_id, request, _settings, signal) => {
          if (blocked) {
            started();
            return new Promise<string>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), {
                once: true,
              });
            });
          }
          if (operation === "reconcile_documents") {
            const batch = JSON.parse(request.prompt) as {
              atoms: { id: string }[];
            };
            return JSON.stringify({
              matches: batch.atoms.map((atom) => ({
                atom_id: atom.id,
                relation: "unrelated",
                confidence: "high",
              })),
            });
          }
          return JSON.stringify({
            headline: "Recovered summary",
            summary_markdown: "Recovered summary",
            topics: [],
          });
        },
      );
      await service.upsert("one", {
        text: "The release is scheduled for Monday",
      });
      const entities = await service.request<{ items: { id: string }[] }>(
        "one",
        "list_entities",
      );
      const input =
        operation === "entity_page_regenerate"
          ? { entity_id: entities.items[0]!.id }
          : {};
      if (operation === "reconcile_documents")
        await service.request("one", "document_save", {
          name: "MEMORY.md",
          content: "The owner works on Wednesday",
        });
      const controller = new AbortController();
      const working = service.request(
        "one",
        operation,
        input,
        controller.signal,
      );
      const rejected = expect(working).rejects.toMatchObject({
        name: "AbortError",
      });
      await modelStarted;
      expect(await service.list("one")).toHaveLength(1);
      controller.abort();
      await rejected;
      expect(await service.request("one", "status")).toMatchObject({
        failed: false,
      });
      blocked = false;
      const retry = await service.request<Record<string, unknown>>(
        "one",
        operation,
        input,
      );
      expect(retry).toMatchObject(
        operation === "reconcile_documents"
          ? { status: "complete" }
          : { success: true },
      );
    },
    15000,
  );
  it("cancels a queued worker request without stopping active work or later requests", async () => {
    const directory = await mkdtemp(join(tmpdir(), "yomni-memory-queue-"));
    let started!: () => void;
    const modelStarted = new Promise<void>((done) => {
      started = done;
    });
    let release!: (text: string) => void;
    let first = true;
    const worker = new OctopMemoryWorker(
      resolve(
        "runtime/python/python",
        process.platform === "win32" ? "python.exe" : "bin/python3",
      ),
      resolve("runtime/worker.py"),
      join(directory, "memory.sqlite"),
      "queue_test",
      join(directory, "workspace"),
      async () => {
        if (!first) return JSON.stringify({ candidates: [], episodes: [] });
        first = false;
        started();
        return new Promise<string>((done) => {
          release = done;
        });
      },
    );
    try {
      await worker.request("capture_turn", {
        runId: "run",
        sessionId: "chat",
        user: "Queue evidence",
        assistant: "Okay",
      });
      const active = worker.request("extract", { sessionId: "chat" });
      await modelStarted;
      const controller = new AbortController();
      const queued = worker.request(
        "yomni_save",
        { text: "This cancelled write must never run" },
        30000,
        controller.signal,
      );
      const rejected = expect(queued).rejects.toMatchObject({
        name: "AbortError",
      });
      controller.abort();
      await rejected;
      expect(worker.stopped).toBe(false);
      release(JSON.stringify({ candidates: [], episodes: [] }));
      expect(await active).toMatchObject({ failure_reason: null });
      expect(await worker.request("yomni_list")).toEqual([]);
      const completed = new AbortController();
      await worker.request("handshake", {}, 30000, completed.signal);
      completed.abort();
      expect(worker.stopped).toBe(false);
      await worker.request("yomni_save", { text: "A later write succeeds" });
      expect(await worker.request("yomni_list")).toMatchObject([
        { text: "A later write succeeds" },
      ]);
    } finally {
      worker.close();
      await worker.waitForClose();
    }
  }, 15000);
  it("releases cancelled maintenance gates without cancelling a prior operation", async () => {
    const { service } = await fixture();
    await service.upsert("one", { text: "Preserved through maintenance" });
    const first = service.request("one", "storage_optimize");
    const controller = new AbortController();
    const queued = service.request(
      "one",
      "storage_optimize",
      {},
      controller.signal,
    );
    const rejected = expect(queued).rejects.toMatchObject({
      name: "AbortError",
    });
    controller.abort();
    await rejected;
    expect(await first).toMatchObject({ complete: true });
    const cancelled = service.request(
      "one",
      "storage_optimize",
      {},
      AbortSignal.timeout(1),
    );
    await expect(cancelled).rejects.toMatchObject({ name: "TimeoutError" });
    expect(await service.request("one", "storage_optimize")).toMatchObject({
      complete: true,
    });
    expect(await service.list("one")).toMatchObject([
      { text: "Preserved through maintenance" },
    ]);
  }, 15000);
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
