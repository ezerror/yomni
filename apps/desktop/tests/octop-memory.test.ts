import { mkdtemp, readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  AssistantMemoryService,
  type AssistantMemoryPorts,
} from "../src/main/services/assistant-memory-service";

const instances: AssistantMemoryService[] = [];
afterEach(() => {
  for (const instance of instances.splice(0)) instance.dispose();
});
async function fixture(model?: AssistantMemoryPorts["model"]) {
  const root = await mkdtemp(join(tmpdir(), "pal-octop-memory-"));
  const service = new AssistantMemoryService(root, {
    runtimeDirectory: resolve("memory-runtime"),
    workspace: (id) => join(root, "workspaces", id),
    ...(model ? { model } : {}),
  });
  instances.push(service);
  return { root, service };
}
describe("bundled Octop Memory", { timeout: 20000 }, () => {
  it("bases proactive care on real extracted episodes, active hours and the last check-in", async () => {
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
    await service.request("one", "settings_save", {
      proactive: {
        enabled: true,
        activeStart: "00:00",
        activeEnd: "00:00",
        minIntervalHours: 1,
        maxIntervalHours: 24,
      },
    });
    const later = new Date(Date.now() + 2 * 3600000).toISOString();
    expect(await service.proactiveDue("one", later)).toBe(true);
    expect(await service.proactiveDue("one", later, later)).toBe(false);
    const noon = new Date(later);
    noon.setHours(12, 0, 0, 0);
    await service.request("one", "settings_save", {
      proactive: { activeStart: "09:00", activeEnd: "10:00" },
    });
    expect(await service.proactiveDue("one", noon.toISOString())).toBe(false);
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
