import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionId } from "@anypal/contracts";
import {
  AssistantService,
  type AssistantServicePorts,
} from "../src/assistant-service";
import type { AssistantMemoryService } from "../src/assistant-memory-service";
import type { AssistantSummary, Conversation } from "../shared/types";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
const memory = () => ({
  register: vi.fn(async () => {}),
  setEnabled: vi.fn(),
  onChanged: vi.fn(() => () => {}),
  remove: vi.fn(async () => {}),
  dispose: vi.fn(async () => {}),
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "pal-assistant-plugin-"));
  roots.push(root);
  const rows = new Map<string, Conversation>();
  let sequence = 1;
  const ports: AssistantServicePorts = {
    projects: { get: async (id) => ({ id }) },
    conversations: {
      list: async () =>
        [...rows.values()].map(({ assistant: _legacy, ...native }) => native),
      get: async (id) => rows.get(id) ?? null,
      create: async (projectId, workspaceBinding) => {
        const row = {
          id: `00000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}` as SessionId,
          projectId,
          title: "New chat",
          createdAt: "2026-10-29T00:00:00Z",
          updatedAt: "2026-10-29T00:00:00Z",
          messages: [],
          workspaceBinding,
        };
        rows.set(row.id, row);
        return row;
      },
      update: async (id, patch) => {
        const row = { ...rows.get(id)!, ...patch };
        rows.set(id, row);
        return row;
      },
      bind: async (id, projectId, workspaceBinding) => {
        const row = { ...rows.get(id)!, projectId, workspaceBinding };
        rows.set(id, row);
        return row;
      },
    },
    id: () => `identity-${sequence++}`,
  };
  return { root, rows, ports };
}
it.each(["legacy", "mainSessionId"])(
  "imports %s navigation before hiding chats and preserves legacy tasks and directories",
  async (mode) => {
    const { root, rows, ports } = await fixture();
    const id = "legacy";
    const sessionId = "00000000-0000-4000-8000-000000000099" as SessionId;
    const assistant: AssistantSummary = {
      id,
      name: "Saved",
      prompt: "Saved instructions",
      executor: { source: "pal.app-assistants.source", id },
      memoryEnabled: true,
      workspacePath: join(root, "existing-workspace"),
      mainSessionId: sessionId,
      createdAt: "old",
      updatedAt: "old",
    };
    const tasks = [
      {
        id: "old-task",
        assistantId: id,
        sessionId: "old-task-session",
        status: "running",
        extra: { untouched: true },
      },
    ];
    await writeFile(
      join(root, "assistants.json"),
      JSON.stringify({ version: 1, assistants: [assistant], tasks }),
    );
    rows.set(sessionId, {
      id: sessionId,
      projectId: "independent",
      title: "History",
      createdAt: "old",
      updatedAt: "old",
      messages: [
        {
          id: "message",
          role: "user",
          content: "Preserve me",
          createdAt: "old",
        },
      ],
      ...(mode === "legacy"
        ? { assistant: { id, kind: "chat" as const } }
        : {}),
    });
    const update = ports.conversations.update;
    ports.conversations.update = async (id, patch) => {
      const committed = JSON.parse(
        await readFile(join(root, "assistants.json"), "utf8"),
      );
      expect(committed.sessions[sessionId]).toEqual({
        id: "legacy",
        kind: "chat",
      });
      return update(id, patch);
    };
    const mem = memory();
    const service = new AssistantService(
      root,
      ports,
      mem as unknown as AssistantMemoryService,
    );
    await service.initialize();
    expect(service.get(id).workspacePath.toLowerCase()).toBe(
      assistant.workspacePath.toLowerCase(),
    );
    expect(rows.get(sessionId)).toMatchObject({
      hidden: true,
      messages: [{ content: "Preserve me" }],
    });
    expect(await service.conversations(id)).toMatchObject([
      { id: sessionId, hidden: true },
    ]);
    expect(
      JSON.parse(await readFile(join(root, "assistants.json"), "utf8")).tasks,
    ).toEqual(tasks);
    await service.dispose();
  },
);
it("creates multiple ordinary hidden chats and durably owns their navigation without host assistant fields", async () => {
  const { root, rows, ports } = await fixture();
  const mem = memory();
  const service = new AssistantService(
    root,
    ports,
    mem as unknown as AssistantMemoryService,
  );
  await service.initialize();
  const identity = service.list()[0]!;
  const first = await service.open(identity.id);
  const second = await service.open(identity.id, { fresh: true });
  expect(first.id).not.toBe(second.id);
  expect(rows.get(first.id)).toMatchObject({
    hidden: true,
    workspaceBinding: { path: identity.workspacePath },
  });
  expect(rows.get(first.id)).not.toHaveProperty("assistant");
  const changed = vi.fn();
  service.onChanged(changed);
  expect(await service.conversations(identity.id)).toHaveLength(2);
  await service.conversation(second.id);
  await service.conversations(identity.id);
  expect(changed).not.toHaveBeenCalled();
  await service.dispose();
  const restored = new AssistantService(
    root,
    ports,
    memory() as unknown as AssistantMemoryService,
  );
  await restored.initialize();
  expect(await restored.open(identity.id)).toMatchObject({ id: second.id });
  expect(await restored.conversations(identity.id)).toHaveLength(2);
  await restored.remove(identity.id);
  await restored.dispose();
  const empty = new AssistantService(
    root,
    ports,
    memory() as unknown as AssistantMemoryService,
  );
  await empty.initialize();
  expect(empty.list()).toEqual([]);
  expect(rows.size).toBe(2);
  await empty.dispose();
});
it("awaits memory teardown and disposes it once", async () => {
  const { root, ports } = await fixture();
  const mem = memory();
  let release!: () => void;
  mem.dispose.mockImplementation(
    () =>
      new Promise<void>((done) => {
        release = done;
      }),
  );
  const service = new AssistantService(
    root,
    ports,
    mem as unknown as AssistantMemoryService,
  );
  await service.initialize();
  const stopped = vi.fn();
  const first = service.dispose().then(stopped);
  const second = service.dispose();
  await Promise.resolve();
  await Promise.resolve();
  expect(stopped).not.toHaveBeenCalled();
  release();
  await Promise.all([first, second]);
  expect(mem.dispose).toHaveBeenCalledOnce();
});
