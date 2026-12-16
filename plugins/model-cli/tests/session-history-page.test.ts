import { resolve } from "node:path";
import type { AgentSessionHistoryMessage } from "@yomni/contracts/model-cli";
import type { PluginUiRequest, ToolContext } from "@yomni/contracts";
import { expect, it, vi } from "vitest";
import {
  sessionHistoryPanel,
  type HistoryPanelView,
} from "../src/session-history-panel";
import { readOriginalPrompt } from "../src/session-history-prompt";
import { sessionRecord } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

const root = resolve("history");
const path = resolve(root, "transcript.jsonl");
const context = { signal: new AbortController().signal, workspacePath: root };
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

async function fixture(messages: AgentSessionHistoryMessage[]) {
  const record = sessionRecord("codex", root, path, "native", new Date(), {
    cwd: root,
    messages,
    title: "Long transcript",
  });
  const history = new SessionHistory(async () => ({
    records: [record],
    partial: false,
  }));
  await history.refresh(context);
  return { history, key: record.entry.key, record };
}

it("bounds the first prompt as well as a single oversized message, preserves its start and marks it", async () => {
  const text = "1:yyy" + "👋中".repeat(800000) + " END";
  const { history, key, record } = await fixture([{ role: "user", text }]);
  try {
    const page = history.details(key, context);
    expect(bytes(page)).toBeLessThan(1024 * 1024);
    expect(page.firstPromptShortened).toBe(true);
    expect(page.firstPrompt?.endsWith("\ud83d")).toBe(false);
    expect(page.messages).toHaveLength(1);
    const first = page.messages[0]!;
    expect(first.shortened).toBe(true);
    expect(first.text.startsWith("1:yyy")).toBe(true);
    expect(first.text).not.toMatch(/[\ud800-\udfff]/u);
    expect(text.startsWith(first.text)).toBe(true);
    expect(record.messages[0]!.text.length).toBe(text.length);
  } finally {
    history.close();
  }
}, 15000);

function longMessages() {
  return Array.from({ length: 20 }, (_, i) => ({
    role: "user" as const,
    text: i + 1 + ":" + "x".repeat(250 * 1024),
  }));
}
it("paginates back from the tail without losing any of twenty 250 KiB messages", async () => {
  const messages = longMessages();
  const { history, key } = await fixture(messages);
  try {
    const page = history.details(key, context);
    expect(page.messages.length).toBeGreaterThan(0);
    expect(page.messages.at(-1)!.text.length).toBe(
      messages.at(-1)!.text.length,
    );
    expect(page.window.start).toBeGreaterThan(0);
    expect(page.window.end).toBe(20);
    let cursor = page,
      start = 20;
    const seen: number[] = [];
    for (let guard = 0; ; guard++) {
      expect(guard).toBeLessThan(30);
      expect(bytes(cursor)).toBeLessThan(1024 * 1024);
      expect(cursor.window.end).toBe(start);
      expect(cursor.messages.length).toBeGreaterThan(0);
      seen.unshift(
        ...cursor.messages.map((item) => Number(item.text.split(":")[0])),
      );
      start = cursor.window.start;
      if (!start) break;
      cursor = history.details(key, context, {
        before: start,
        version: cursor.window.version,
      });
    }
    expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  } finally {
    history.close();
  }
}, 15000);

it("catches up forward by bytes from zero to all twenty 250 KiB messages", async () => {
  const { history, key } = await fixture(longMessages());
  try {
    const page = history.details(key, context);
    const next: number[] = [];
    let end = 0;
    for (let guard = 0; end < 20; guard++) {
      expect(guard).toBeLessThan(30);
      const following = history.details(key, context, {
        after: end,
        version: page.window.version,
      });
      expect(bytes(following)).toBeLessThan(1024 * 1024);
      expect(following.window.start).toBe(end);
      expect(following.messages.length).toBeGreaterThan(0);
      expect(following.messages.every((item) => !item.shortened)).toBe(true);
      next.push(
        ...following.messages.map((item) => Number(item.text.split(":")[0])),
      );
      end = following.window.end;
    }
    expect(next).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  } finally {
    history.close();
  }
}, 15000);

it("marks a single three MiB input as shortened while sending its real prefix", async () => {
  const text = "1:" + "y".repeat(3 * 1024 * 1024);
  const { history, key } = await fixture([{ role: "user", text }]);
  try {
    const page = history.details(key, context);
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0]?.shortened).toBe(true);
    expect(page.messages[0]?.text.startsWith("1:yyy")).toBe(true);
    expect(bytes(page.messages)).toBeLessThanOrEqual(512 * 1024);
  } finally {
    history.close();
  }
}, 15000);

it("counts JSON escaping, places an oversized input alone, and preserves the next message", async () => {
  const text = '\u0000\\"👋\n'.repeat(45000);
  const { history, key } = await fixture([
    { role: "user", text: "first" },
    { role: "assistant", text },
    { role: "user", text: "last" },
  ]);
  try {
    const tail = history.details(key, context);
    expect(tail.messages.map((m) => m.text)).toEqual(["last"]);
    const version = tail.window.version;
    const middle = history.details(key, context, {
      before: tail.window.start,
      version,
    });
    expect(middle.messages).toHaveLength(1);
    expect(middle.messages[0]?.shortened).toBe(true);
    expect(text.startsWith(middle.messages[0]!.text)).toBe(true);
    expect(bytes(middle.messages)).toBeLessThanOrEqual(512 * 1024);
    expect(
      history.details(key, context, { after: middle.window.end, version }),
    ).toEqual(tail);
    expect(
      history.details(key, context, { before: middle.window.start, version })
        .messages[0]!.text,
    ).toBe("first");
  } finally {
    history.close();
  }
});

it("assembles the original user prompt on demand across emoji and refuses incomplete copies", async () => {
  const text = "x".repeat(65535) + "👋你好" + "y".repeat(73000) + " 原文 ";
  const { history, key } = await fixture([
    { role: "assistant", text: "A" },
    { role: "user", text },
  ]);
  try {
    const details = history.details(key, context);
    const read = vi.fn(
      async ({
        key,
        version,
        offset,
      }: {
        key: string;
        version: string;
        offset: number;
      }) => {
        const chunk = history.promptChunk(key, version, offset);
        expect(chunk.text).not.toMatch(/[\ud800-\udfff]/u);
        return chunk;
      },
    );
    expect(await readOriginalPrompt(details, read)).toBe(text);
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[1]![0].offset).toBe(65535);
    await expect(
      readOriginalPrompt(details, async (input) =>
        input.offset ? undefined : read(input),
      ),
    ).rejects.toThrow();
    await expect(
      readOriginalPrompt(details, async (input) => ({
        ...(await read(input)),
        version: "stale",
      })),
    ).rejects.toThrow();
    await expect(
      readOriginalPrompt(details, async (input) => ({
        ...(await read(input)),
        offset: 0,
      })),
    ).rejects.toThrow();
    expect(() =>
      history.promptChunk(key, details.window.version, text.length),
    ).toThrow();
    expect(() =>
      history.details(key, context, {
        version: details.window.version,
        after: 3,
      }),
    ).toThrow();
  } finally {
    history.close();
  }
});

it("invalidates cursors and incomplete copies when a scan replaces the same native key", async () => {
  const when = new Date("2026-12-12T10:00:00Z");
  const record = (value: string) =>
    sessionRecord("codex", root, path, "same", when, {
      cwd: root,
      title: "Repeated key",
      messages: Array.from({ length: 10 }, (_, i) => ({
        role: "user",
        text: i + value.repeat(i ? 1 : 70000),
      })),
    });
  let current = record("a");
  const history = new SessionHistory(async () => ({
    records: [current],
    partial: false,
  }));
  const key = current.entry.key;
  try {
    await history.refresh(context, ["codex"]);
    const before = history.details(key, context);
    const cursor = {
      version: before.window.version,
      before: before.window.start,
    };
    expect(history.details(key, context, cursor).messages).toHaveLength(2);
    const result = readOriginalPrompt(
      before,
      async ({ key, version, offset }) => {
        const part = history.promptChunk(key, version, offset);
        current = record("b");
        await history.refresh(context, ["codex"], true);
        return part;
      },
    );
    await expect(result).rejects.toThrow();
    expect(current.entry.key).toBe(key);
    const after = history.details(key, context, cursor);
    expect(after.window.version).not.toBe(cursor.version);
    expect(after.messages).toHaveLength(8);
    expect(after.messages[7]!.text).toBe("9b");
  } finally {
    history.close();
  }
});

it("pages parent and child independently and never hands prompt data to a different selection", async () => {
  const make = (name: string, parentId?: string) =>
    sessionRecord(
      "codex",
      root,
      resolve(root, name + ".jsonl"),
      name,
      new Date(),
      {
        cwd: root,
        title: name,
        ...(parentId ? { parentId } : {}),
        messages: Array.from({ length: 12 }, (_, i) => ({
          role: "user",
          text: name + i + (i ? "" : "🙂".repeat(40000)),
        })),
      },
    );
  const parent = make("parent"),
    child = make("child", parent.id),
    other = make("other");
  const scan = vi.fn(async () => ({
    records: [parent, child, other],
    partial: false,
  }));
  const history = new SessionHistory(scan);
  const panel = sessionHistoryPanel(history, {
    workspaces: async () => [
      { path: root, projectId: "project", projectName: "Test" },
    ],
    prepareTerminal: async () => {
      throw new Error("unexpected launch");
    },
    reveal: async () => {},
    openWorkspace: async () => {},
  });
  const request: PluginUiRequest = {
    id: panel.id,
    sessionId: "session",
    locale: "en",
  };
  const ctx = {
    ...context,
    projectId: "project",
    sessionId: "session",
  } as ToolContext;
  const render = async () =>
    (await panel.render(request, ctx)).data as HistoryPanelView;
  const act = async (id: string, value: unknown) => {
    await panel.act!(
      { id, value: typeof value === "string" ? value : JSON.stringify(value) },
      ctx,
      request,
    );
    return render();
  };
  try {
    await render();
    const key = parent.entry.key;
    const first = (await act("details", key)).details!;
    const version = first.window!.version;
    const second = (await act("subagent-details", child.entry.key)).subagent!;
    const childRequest = {
      key: child.entry.key,
      version: second.window!.version,
      before: 4,
    };
    const childPage = await act("message-page", childRequest);
    expect(childPage.details?.window?.start).toBe(4);
    expect(
      childPage.subagent?.messages.map((item) => item.text.slice(0, 6)),
    ).toEqual(["child0", "child1", "child2", "child3"]);
    const old = await act("message-page", { key, version, before: 4 });
    expect(old.details?.window?.start).toBe(0);
    expect(old.subagent?.window?.end).toBe(4);
    expect(
      await readOriginalPrompt(
        first,
        async (input) => (await act("prompt-chunk", input)).promptChunk,
      ),
    ).toBe(parent.messages[0]?.text);
    expect((await render()).promptChunk).toBeUndefined();
    expect(
      (await act("message-page", { key, version, after: 4 })).details?.window
        ?.start,
    ).toBe(4);
    await act("subagent-details", child.entry.key);
    await expect(act("message-page", childRequest)).rejects.toThrow();
    const reopened = await act("subagent-details", child.entry.key);
    expect(reopened.subagent?.window?.start).toBe(4);
    await act("details", other.entry.key);
    await expect(
      act("prompt-chunk", { key, version, offset: 0 }),
    ).rejects.toThrow();
    await expect(
      act("message-page", { key, version, before: 4, after: 4 }),
    ).rejects.toThrow();
    expect((await render()).details?.entry.key).toBe(other.entry.key);
    expect(scan).toHaveBeenCalledTimes(1);
  } finally {
    history.close();
  }
});
