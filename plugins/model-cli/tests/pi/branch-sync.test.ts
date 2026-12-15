import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import type { PluginContext, ServiceCallContext } from "@yomni/contracts";
import type { ConversationRecordMessage } from "@yomni/contracts/conversation-records";
import { preparePiHandoff } from "../../src/pi/terminal-handoff";
import { preparePiHistoryAdoption } from "../../src/pi/history-adoption";
import { PiPackageStore } from "../../src/pi/package-store";
import { readPiChatBinding } from "../../src/pi/session-file";

const row = (id: string, parentId: string | null, text = id) => ({
  type: "message",
  id,
  parentId,
  message: {
    role: id.startsWith("u") ? "user" : "assistant",
    content: text,
    timestamp: 1234,
  },
});
const lines = (...rows: unknown[]) =>
  rows.map((r) => JSON.stringify(r) + "\n").join("");
async function fixture() {
  const storage = await mkdtemp(join(tmpdir(), "pi-branch-"));
  onTestFinished(() => rm(storage, { recursive: true, force: true }));
  let record = {
    id: "chat",
    revision: 0,
    messages: [] as readonly ConversationRecordMessage[],
  };
  const write = vi.fn(
    async (
      _: unknown,
      input: { appendMessages: ConversationRecordMessage[] },
    ) => {
      record = {
        ...record,
        revision: record.revision + 1,
        messages: [...record.messages, ...input.appendMessages],
      };
      return record;
    },
  );
  const signal = new AbortController().signal;
  const context: ServiceCallContext = {
    caller: "yomni.terminal",
    depth: 0,
    sessionId: "chat",
    signal,
  };
  const host = {
    storagePath: storage,
    signal,
    services: {
      workspaceContext: { call: async () => ({ path: storage }) },
      recordsQuery: { call: async () => record },
      recordsWrite: { call: write },
    },
  } as unknown as PluginContext;
  const packages = new PiPackageStore(
    join(storage, "native"),
    async () => undefined,
  );
  const open = () => preparePiHandoff(host, context, packages);
  const first = await open();
  return {
    storage,
    open,
    first,
    write,
    append: (...rows: object[]) => appendFile(first.file, lines(...rows)),
    messages: () => record.messages.map((m) => m.content),
  };
}
it("reads a terminal branch in parent order and ignores abandoned messages, tools and metadata", async () => {
  const f = await fixture();
  try {
    await f.append(
      row("u", null),
      row("discard", "u"),
      {
        ...row("old-tool", "discard"),
        message: {
          role: "toolResult",
          toolCallId: "gone",
          content: "obsolete",
        },
      },
      { type: "model_change", id: "config", parentId: "u", modelId: "local" },
      row("live", "config"),
    );
    await Promise.all([f.first.sync(), f.first.sync()]);
    expect(f.messages()).toEqual(["u", "live"]);
    expect(f.write).toHaveBeenCalledOnce();
    const adopted = await preparePiHistoryAdoption(
      f.storage,
      "another",
      f.first.file,
      f.storage,
    );
    expect(adopted.map((m) => m.content)).toEqual(f.messages());
  } finally {
    f.first.release();
  }
});
it("catches up from a common ancestor even when the selected path started before the saved leaf", async () => {
  const f = await fixture();
  try {
    await f.append(row("u", null), row("a", "u"), row("b", "u"));
    await f.first.sync();
    expect(f.messages()).toEqual(["u", "b"]);
    await f.append(
      row("u-new", "a"),
      row("unused", "u-new"),
      row("answer", "u-new"),
    );
    await f.first.sync();
    expect(f.messages()).toEqual(["u", "b", "a", "u-new", "answer"]);
    await f.append(row("back", "b"));
    await f.first.sync();
    expect(f.messages()).toEqual(["u", "b", "a", "u-new", "answer", "back"]);
    expect(await readPiChatBinding(f.first.directory)).toMatchObject({
      count: 6,
      leaf: "back",
    });
  } finally {
    f.first.release();
  }
});
it.each([
  "duplicate",
  "cycle",
  "missing",
  "changed-root",
  "changed-cwd",
  "same-leaf",
  "bad-parent",
  "missing-claim",
])(
  "does not advance the binding on %s and permits a clean retry",
  async (mode) => {
    const f = await fixture();
    try {
      await f.append(row("u", null));
      await f.first.sync();
      const original = await readFile(f.first.file, "utf8");
      const before = await readPiChatBinding(f.first.directory);
      if (mode === "duplicate")
        await f.append(row("u", "u", "different"), row("new", "u"));
      if (mode === "cycle") await f.append(row("c", "d"), row("d", "c"));
      if (mode === "missing") await f.append(row("new", "missing"));
      if (mode === "bad-parent")
        await f.append({ ...row("new", "u"), parentId: 5 });
      if (mode === "same-leaf")
        await writeFile(
          f.first.file,
          original.replace('"content":"u"', '"content":"changed"'),
        );
      if (["changed-root", "changed-cwd", "missing-claim"].includes(mode)) {
        const [header] = original.split("\n").map((s) => s && JSON.parse(s));
        if (mode === "changed-root") header.id = "different";
        if (mode === "changed-cwd") header.cwd = tmpdir();
        await writeFile(
          f.first.file,
          lines(
            header,
            ...(mode === "missing-claim" ? [] : [row("u", null)]),
            row("new", mode === "missing-claim" ? null : "u"),
          ),
        );
      }
      await expect(f.first.sync()).rejects.toThrow();
      expect(f.messages()).toEqual(["u"]);
      expect(await readPiChatBinding(f.first.directory)).toEqual(before);
      await writeFile(f.first.file, original + lines(row("ok", "u")));
      await f.first.sync();
      expect(f.messages()).toEqual(["u", "ok"]);
    } finally {
      f.first.release();
    }
  },
);
it("does not open a replaced Pi file with the same leaf after restart", async () => {
  const f = await fixture();
  await f.append(row("u", null));
  await f.first.sync();
  f.first.release();
  const saved = await readFile(f.first.file, "utf8");
  await writeFile(
    f.first.file,
    saved.replace('"content":"u"', '"content":"other"'),
  );
  await expect(f.open()).rejects.toMatchObject({ code: "TERMINAL_HISTORY" });
  await writeFile(f.first.file, saved);
  const reopened = await f.open();
  reopened.release();
});
it("rejects duplicate branch ids during history adoption", async () => {
  const f = await fixture();
  try {
    await f.append(row("u", null), row("u", null, "alias"));
    await expect(
      preparePiHistoryAdoption(f.storage, "adopt", f.first.file, f.storage),
    ).rejects.toThrow();
  } finally {
    f.first.release();
  }
});
