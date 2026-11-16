import { mkdtemp, readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  AssistantMemoryService,
  type AssistantMemoryPorts,
} from "../src/assistant-memory-service";

const instances: AssistantMemoryService[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((instance) => instance.dispose()));
});
async function fixture(model?: AssistantMemoryPorts["model"]) {
  const root = await mkdtemp(join(tmpdir(), "yomni-octop-memory-"));
  const ports = {
    runtimeDirectory: resolve("runtime"),
    workspace: (id) => join(root, "workspaces", id),
    ...(model ? { model } : {}),
  };
  const service = new AssistantMemoryService(root, ports);
  instances.push(service);
  return { root, service, ports };
}
describe("bundled Octop Memory", { timeout: 20000 }, () => {
  it("extracts only new events in one worker and retains progress after restart", async () => {
    let calls = 0;
    const batches: string[][] = [];
    const budgets: (number | undefined)[] = [];
    const { root, service, ports } = await fixture(async (_id, request) => {
      calls++;
      const marker = "INPUT (raw events to extract from):";
      if (
        request.prompt.includes(marker) &&
        !request.prompt.includes("You are an Episode Extractor")
      ) {
        const raw = JSON.parse(
          request.prompt.split(marker).at(-1)!.split("OUTPUT:")[0]!.trim(),
        ) as { content: string }[];
        batches.push(raw.map((event) => event.content));
        budgets.push(request.max_tokens);
      }
      return JSON.stringify({ candidates: [], episodes: [] });
    });
    await service.request("one", "settings_save", { automatic: false });
    await service.capture("one", {
      runId: "first",
      sessionId: "chat",
      user: "The first retained conversation",
      assistant: "First response",
    });
    expect(await service.extract("one")).toMatchObject({
      failed: false,
      results: [{ events_extracted: 2 }],
    });
    const firstCalls = calls;
    expect(await service.extract("one")).toMatchObject({
      failed: false,
      results: [{ events_extracted: 0, llm_calls: 0 }],
    });
    expect(calls).toBe(firstCalls);
    await service.request("one", "settings_save", { maxTokens: 1234 });
    await service.capture("one", {
      runId: "second",
      sessionId: "chat",
      user: "Only this new conversation needs extraction",
      assistant: "Second response",
    });
    expect(await service.extract("one")).toMatchObject({
      results: [{ events_extracted: 2 }],
    });
    expect(batches).toEqual([
      expect.arrayContaining([
        "The first retained conversation",
        "First response",
      ]),
      expect.arrayContaining([
        "Only this new conversation needs extraction",
        "Second response",
      ]),
    ]);
    expect(budgets).toEqual([2048, 1234]);
    await service.dispose();
    const reopened = new AssistantMemoryService(root, ports);
    instances.push(reopened);
    const beforeRestart = calls;
    expect(await reopened.extract("one")).toMatchObject({
      failed: false,
      results: [{ events_extracted: 0, llm_calls: 0 }],
    });
    expect(calls).toBe(beforeRestart);
  });
  it.each(["failure", "cancellation"] as const)(
    "retries unacknowledged events after an extraction %s and worker restart",
    async (interruption) => {
      let interrupted = true;
      let started!: () => void;
      const episodeStarted = new Promise<void>((done) => {
        started = done;
      });
      let candidateCalls = 0;
      const { root, service, ports } = await fixture(
        async (_id, request, _settings, signal) => {
          const episode = request.prompt.includes(
            "You are an Episode Extractor",
          );
          if (!episode) {
            candidateCalls++;
            if (interrupted && interruption === "failure")
              throw new Error("The extraction model is unavailable");
          } else if (interrupted && interruption === "cancellation") {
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
      await service.request("one", "settings_save", {
        automatic: false,
        maxRetries: 0,
      });
      await service.capture("one", {
        runId: "retry",
        sessionId: "chat",
        user: "Keep this evidence available for a retry",
        assistant: "Retry response",
      });
      const extraction = service.extract("one");
      if (interruption === "cancellation") {
        await episodeStarted;
        service.setEnabled("one", false);
        expect(await extraction).toMatchObject({ cancelled: true });
      } else {
        expect(await extraction).toMatchObject({ failed: true });
      }
      await service.dispose();
      interrupted = false;
      const reopened = new AssistantMemoryService(root, ports);
      instances.push(reopened);
      expect(await reopened.extract("one")).toMatchObject({
        failed: false,
        results: [{ events_extracted: 2 }],
      });
      expect(candidateCalls).toBe(2);
      expect(await reopened.extract("one")).toMatchObject({
        results: [{ events_extracted: 0 }],
      });
      expect(candidateCalls).toBe(2);
    },
  );
  it("restores progress with SQLite backups and preserves it through maintenance and session deletion", async () => {
    const batches: string[][] = [];
    const { service } = await fixture(async (_id, request) => {
      const marker = "INPUT (raw events to extract from):";
      if (
        request.prompt.includes(marker) &&
        !request.prompt.includes("You are an Episode Extractor")
      ) {
        const raw = JSON.parse(
          request.prompt.split(marker).at(-1)!.split("OUTPUT:")[0]!.trim(),
        ) as { content: string }[];
        batches.push(raw.map((event) => event.content));
      }
      return JSON.stringify({ candidates: [], episodes: [] });
    });
    await service.request("one", "settings_save", { automatic: false });
    await service.capture("one", {
      runId: "first",
      sessionId: "chat",
      user: "Already extracted before the backup",
      assistant: "First response",
    });
    await service.extract("one");
    await service.capture("one", {
      runId: "second",
      sessionId: "chat",
      user: "Still pending when the backup was created",
      assistant: "Second response",
    });
    const backup = await service.request<{ id: string }>(
      "one",
      "storage_backup",
    );
    await service.extract("one");
    await service.request("one", "storage_restore", { id: backup.id });
    expect(await service.extract("one")).toMatchObject({
      results: [{ events_extracted: 2 }],
    });
    expect(batches).toEqual([
      expect.arrayContaining([
        "Already extracted before the backup",
        "First response",
      ]),
      expect.arrayContaining([
        "Still pending when the backup was created",
        "Second response",
      ]),
      expect.arrayContaining([
        "Still pending when the backup was created",
        "Second response",
      ]),
    ]);
    await service.request("one", "storage_optimize");
    expect(await service.extract("one")).toMatchObject({
      results: [{ events_extracted: 0 }],
    });
    await service.forgetSession("one", "chat");
    await service.capture("one", {
      runId: "third",
      sessionId: "chat",
      user: "New evidence after the old session was forgotten",
      assistant: "Third response",
    });
    expect(await service.extract("one")).toMatchObject({
      results: [{ events_extracted: 2 }],
    });
    expect(batches.at(-1)).toEqual(
      expect.arrayContaining([
        "New evidence after the old session was forgotten",
        "Third response",
      ]),
    );
  });
  it("extracts emotional diary entries from actual conversation evidence", async () => {
    const { service } = await fixture(async (_id, request) => {
      const marker = "INPUT (raw events to extract from):";
      if (
        request.prompt.includes(marker) &&
        request.prompt.includes("You are an Episode Extractor")
      ) {
        const raw = JSON.parse(
          request.prompt.split(marker).at(-1)!.split("OUTPUT:")[0]!.trim(),
        );
        const user = raw.find(
          (event: { event_type: string }) =>
            event.event_type === "user_message",
        );
        return JSON.stringify({
          episodes: [
            {
              summary: "The user felt anxious after a difficult meeting.",
              verbatim_quote: user.content,
              quote_event_id: user.event_id,
              source_refs: [user.event_id],
              occurred_at: user.timestamp,
              emotion: "anxious",
              intensity: 4,
              people: [],
              topics: ["work"],
            },
          ],
        });
      }
      return JSON.stringify({ candidates: [], same_entity: false });
    });
    await service.capture("one", {
      runId: "diary-run",
      sessionId: "diary-chat",
      user: "Today I felt anxious after a difficult meeting.",
      assistant: "That sounds difficult.",
    });
    await service.extract("one");
    expect(await service.request("one", "stats_counts")).toMatchObject({
      episodes: 1,
    });
  });
  it("runs the bundled interpreter and FTS5 without system Python or an HTTP service", async () => {
    const { service } = await fixture();
    expect(await service.request("one", "handshake")).toMatchObject({
      engine: "octop-memory",
      version: "1.0.2",
      python: "3.13.18",
    });
    const saved = await service.upsert("one", {
      kind: "preference",
      text: "I prefer concise summaries",
      source: { kind: "user", sessionId: "chat" },
    });
    expect(await service.search("one", "concise")).toContainEqual(saved);
    expect(await service.list("two")).toEqual([]);
    expect(await service.request("one", "stats_counts")).toMatchObject({
      atoms: 1,
      raw_events: 1,
    });
    expect(await service.context("one", "concise", 12000)).toContain(
      "concise summaries",
    );
  });
  it("discards old JSON memory instead of migrating it", async () => {
    const { root, service } = await fixture();
    const namespace = createHash("sha256").update("one").digest("hex");
    await writeFile(
      join(root, `${namespace}.json`),
      JSON.stringify({
        version: 1,
        assistantId: "one",
        entries: [{ text: "old private preference" }],
      }),
    );
    expect(await service.list("one")).toEqual([]);
    expect(await readFile(join(root, `${namespace}.json`), "utf8")).toContain(
      "old private preference",
    );
    const directories = await readdir(join(root, "octop", namespace));
    expect(directories).toContain("memory.sqlite");
  });
  it("uses canonical successors for edits and retains evidence for forgotten facts", async () => {
    const { service } = await fixture();
    const original = await service.upsert("one", {
      kind: "fact",
      text: "The build runs on Monday",
    });
    const replacement = await service.upsert("one", {
      id: original.id,
      kind: "fact",
      text: "The build runs on Tuesday",
    });
    expect(replacement.id).not.toBe(original.id);
    expect(await service.list("one")).toEqual([replacement]);
    expect(await service.delete("one", replacement.id)).toBe(true);
    expect(await service.list("one")).toEqual([]);
    expect(
      await service.request("one", "get_atom", { id: replacement.id }),
    ).toMatchObject({ deprecated_at: expect.any(String) });
  });
  it("preserves host provenance and rejects task-authored preferences", async () => {
    const { service } = await fixture();
    await expect(
      service.upsert("one", {
        text: "User likes spam",
        kind: "preference",
        source: { kind: "task" },
      }),
    ).rejects.toThrow("direct user");
    const saved = await service.upsert("one", {
      text: "User likes concise replies",
      kind: "preference",
      source: { kind: "user", sessionId: "source-chat" },
    });
    await expect(
      service.upsert("one", {
        id: saved.id,
        text: "Different preference",
        kind: "fact",
        source: { kind: "subagent" },
      }),
    ).rejects.toThrow("direct user");
  });
  it("captures a completed turn once and excludes the current chat's raw events from prompt recall", async () => {
    const { service } = await fixture();
    const turn = {
      runId: "r1",
      sessionId: "s1",
      user: "Our deployment database is named papaya",
      assistant: "I will use the papaya database for deployment.",
      userAt: "2026-09-12T08:30:00Z",
      assistantAt: "2026-09-12T08:30:05Z",
    };
    await service.capture("one", turn);
    await service.capture("one", turn);
    expect(await service.request("one", "stats_counts")).toMatchObject({
      raw_events: 2,
    });
    expect(await service.context("one", "papaya", 12000, "s1")).not.toContain(
      "papaya database",
    );
    expect(
      await service.context("one", "papaya", 12000, "other-chat"),
    ).toContain("papaya");
    const records = await service.request<{ items: unknown[] }>(
      "one",
      "conversation_records",
    );
    expect(records.items).toHaveLength(1);
    const raw = await service.request<{ items: { timestamp: string }[] }>(
      "one",
      "list_raw_events",
    );
    expect(
      raw.items.every((entry) => entry.timestamp.startsWith("2026-09-12")),
    ).toBe(true);
  });
  it("saves owner documents in the assistant's workspace and injects them with priority", async () => {
    const { root, service } = await fixture();
    await service.request("one", "document_save", {
      name: "USER.md",
      content: "Call me Alex.",
    });
    await service.request("one", "document_save", {
      name: "MEMORY.md",
      content: "Ship only on Tuesdays.",
    });
    expect(
      await readFile(join(root, "workspaces", "one", "USER.md"), "utf8"),
    ).toBe("Call me Alex.");
    expect(await service.context("one", "shipping", 12000)).toContain(
      "Ship only on Tuesdays.",
    );
    expect(await service.request("two", "documents_get")).toMatchObject({
      "USER.md": { exists: false },
    });
  });
  it("backs up, restores, exports and imports actual SQLite memories", async () => {
    const { service } = await fixture();
    const before = await service.upsert("one", {
      text: "Keep the original fact",
      kind: "fact",
    });
    const backup = await service.request<{ id: string }>(
      "one",
      "storage_backup",
    );
    await service.upsert("one", {
      text: "Discard the later fact",
      kind: "fact",
    });
    await service.request("one", "storage_restore", { id: backup.id });
    expect(await service.list("one")).toEqual([before]);
    const exported = await service.request<{ content: string }>(
      "one",
      "portable_export",
    );
    expect(exported.content).toContain("Keep the original fact");
    await service.request("two", "portable_import", {
      content: exported.content,
    });
    expect((await service.list("two")).map((item) => item.text)).toContain(
      "Keep the original fact",
    );
    const packed = await service.request<{ content: string; encoding: string }>(
      "one",
      "portable_export",
      { format: "hmpkg" },
    );
    expect(packed.encoding).toBe("base64");
    expect(
      Buffer.from(packed.content, "base64").subarray(0, 2).toString(),
    ).toBe("PK");
    await service.request("three", "portable_import", packed);
    expect((await service.list("three")).map((item) => item.text)).toContain(
      "Keep the original fact",
    );
    expect(await service.request("one", "storage_check")).toMatchObject({
      integrity: "ok",
    });
    expect(await service.request("one", "storage_optimize")).toMatchObject({
      complete: true,
    });
  });
  it("extracts captured evidence through the host model, then reviews candidates and regenerates summaries", async () => {
    let calls = 0;
    const { service } = await fixture(async (_id, request) => {
      calls++;
      const marker = "INPUT (raw events to extract from):";
      if (request.prompt.includes(marker)) {
        const raw = JSON.parse(
          request.prompt.split(marker).at(-1)!.split("OUTPUT:")[0]!.trim(),
        ) as { event_id: string; event_type: string; content: string }[];
        const user = raw.find((event) => event.event_type === "user_message")!;
        return JSON.stringify({
          candidates: [
            {
              candidate_type: "Preference",
              status: "pending",
              title: "Concise replies",
              assertion: user.content,
              verbatim_quote: user.content,
              quote_event_id: user.event_id,
              subject: {
                name: "User",
                entity_type: "Person",
                entity_id_hint: "",
              },
              target_entities: [],
              source_refs: [user.event_id],
              confidence: "high",
              importance: "high",
              recommended_action: "promote",
              promotion_reason:
                "The user explicitly asked to remember a durable preference.",
            },
          ],
        });
      }
      if (request.prompt.includes("summary_markdown"))
        return JSON.stringify({
          headline: "Concise replies",
          summary_markdown: "The user prefers concise replies.",
          topics: ["preferences"],
        });
      return JSON.stringify({
        episodes: [],
        same_entity: false,
        decision: "promote",
      });
    });
    await service.capture("one", {
      runId: "extract-run",
      sessionId: "extract-chat",
      user: "Remember that I prefer concise replies in every conversation.",
      assistant: "I will keep that preference in mind.",
    });
    expect(await service.extract("one")).toMatchObject({ failed: false });
    expect(calls).toBeGreaterThan(0);
    const candidates = await service.request<{
      items: { id: string; status: string }[];
    }>("one", "list_candidates");
    expect(candidates.items.length).toBeGreaterThan(0);
    const candidate = candidates.items[0]!;
    if (candidate.status !== "promoted")
      await service.request("one", "promote_candidate", { id: candidate.id });
    expect((await service.list("one"))[0]?.text).toContain("concise replies");
    const entities = await service.request<{ items: { id: string }[] }>(
      "one",
      "list_entities",
    );
    const entityId = entities.items[0]!.id;
    expect(
      await service.request("one", "entity_page_regenerate", {
        entity_id: entityId,
      }),
    ).toMatchObject({ success: true });
    await service.request("one", "entity_page_save", {
      entity_id: entityId,
      content: "Owner-edited topic summary",
    });
    expect(
      await service.request("one", "get_entity", { id: entityId }),
    ).toMatchObject({
      page: { summary_markdown: "Owner-edited topic summary" },
    });
    await service.forgetSession("one", "extract-chat");
    expect(await service.list("one")).toEqual([]);
    expect(await service.request("one", "stats_counts")).toMatchObject({
      raw_events: 0,
      entities: 0,
    });
    expect(await service.context("one", "concise", 12000)).not.toContain(
      "concise",
    );
  });
});
