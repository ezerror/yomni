import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi, onTestFinished } from "vitest";
import type {
  PluginContext,
  PluginUiRequest,
  ToolContext,
} from "@yomni/contracts";
import type { ConversationRecordMessage } from "@yomni/contracts/conversation-records";
import { restoreRecordMessages } from "@yomni/plugin-sdk/conversation-records";
import { ModelCliOwner } from "../../src/owner";
import { SessionHistory } from "../../src/session-history-service";
import { sessionHistoryPanel } from "../../src/session-history-panel";
import { scanSessionHistory } from "../../src/session-history";
import { preparePiHistoryAdoption } from "../../src/pi/history-adoption";
import { piHarnessId } from "../../src/pi/identity";
import { PiOwner } from "../../src/pi/owner";
import {
  PiSessionFile,
  piConversationDirectory,
  readPiChatBinding,
  savePiChatBinding,
} from "../../src/pi/session-file";
import { preparePiHandoff } from "../../src/pi/terminal-handoff";

const msg = (content: string, role = "user") => ({
  role,
  content,
  timestamp: 1000,
});
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "pi-reopen-"));
  const root = join(home, ".pi", "agent"),
    sessions = join(root, "sessions", "repo");
  await mkdir(sessions, { recursive: true });
  const native = PiSessionFile.create(home, sessions);
  const first = native.append("message", { message: msg("question") });
  const old = native.append("message", {
    message: msg("original", "assistant"),
  });
  const storagePath = join(home, "plugin");
  const storage = join(storagePath, "pi");
  const directory = piConversationDirectory(storage, "chat");
  const initial = await preparePiHistoryAdoption(
    storage,
    "chat",
    native.file,
    home,
  );
  const chat = {
    id: "chat",
    projectId: "p",
    revision: 1,
    preferences: { modelSelection: { harness: piHarnessId } },
    messages: [...initial],
  };
  const controller = new AbortController();
  const signal = controller.signal;
  const write = vi.fn(
    async (
      method: string,
      input: {
        expectedRevision: number;
        appendMessages: readonly ConversationRecordMessage[];
      },
    ) => {
      expect(method).toBe("commit");
      expect(input.expectedRevision).toBe(chat.revision);
      chat.messages.push(...input.appendMessages);
      chat.revision++;
      return { ...chat, messages: [...chat.messages] };
    },
  );
  const diagnostic = vi.fn();
  const host = {
    storagePath,
    resourcePath: home,
    pluginId: "yomni.model-cli",
    signal,
    services: {
      diagnostics: { call: diagnostic },
      recordsQuery: {
        call: async (method: string) =>
          method === "list"
            ? [chat]
            : { ...chat, messages: [...chat.messages] },
      },
      recordsWrite: { call: write },
    },
  } as unknown as PluginContext;
  const pi = new PiOwner(host, async () => undefined, storage);
  const owner = new ModelCliOwner(host, pi);
  const scan = () => scanSessionHistory(signal, home, {}, new Set(["pi"]));
  const history = new SessionHistory(scan);
  onTestFinished(async () => {
    history.close();
    await owner.close();
    await rm(home, { recursive: true, force: true });
  });
  const context = {
    signal,
    projectId: "p",
    sessionId: "caller",
    workspacePath: home,
    workspaces: [{ path: home, projectId: "p", projectName: "project" }],
    chatSources: [{ agent: "pi", root }],
  };
  const open = async () =>
    owner.openHistoryChat((await scan()).records[0]!, true, context);
  const handoff = () =>
    preparePiHandoff(
      host,
      {
        sessionId: "chat",
        projectId: "p",
        signal,
        depth: 0,
        caller: "yomni.terminal",
      },
      pi.packages,
      storage,
    );
  return {
    native,
    first,
    old,
    chat,
    context,
    open,
    handoff,
    diagnostic,
    owner,
    write,
    pi,
    directory,
    signal,
    history,
    binding: () => readPiChatBinding(directory),
    text: () => chat.messages.map((m) => m.content),
  };
}
it.each(["continue", "resume-chat"])(
  "reopens a linked Pi chat through %s and imports the active branch exactly once",
  async (action) => {
    const f = await fixture();
    const present = vi.fn();
    const panel = sessionHistoryPanel(f.history, {
      workspaces: async () => f.context.workspaces,
      chatSources: async () => f.context.chatSources,
      findChat: (r, p, s) => f.owner.resumeBoundHistoryChat(r, p, s),
      openChat: (r, resume, c) => f.owner.openHistoryChat(r, resume, c),
      prepareTerminal: async () => {
        throw new Error("unexpected terminal");
      },
      queuePresentation: present,
      reveal: async () => {},
      openWorkspace: async () => {},
    });
    const context = f.context as unknown as ToolContext;
    const request: PluginUiRequest = {
      id: panel.id,
      sessionId: "caller",
      locale: "en",
    };
    const data = (await panel.render(request, context)).data as {
      entries: { key: string }[];
    };
    const act = () =>
      panel.act!(
        {
          id: "session-action",
          value: JSON.stringify({ key: data.entries[0]!.key, action }),
        },
        context,
        request,
      );
    f.native.append("message", { message: msg("ignored") });
    await appendFile(
      f.native.file,
      JSON.stringify({
        id: "new",
        parentId: f.first,
        type: "message",
        message: msg("fresh", "assistant"),
      }) + "\n",
    );
    await act();
    await act();
    expect(present).toHaveBeenCalledWith({ mode: "chat" }, "chat", "p");
    expect(f.text()).toEqual(["question", "original", "fresh"]);
    expect(f.write).toHaveBeenCalledOnce();
    expect(await f.binding()).toMatchObject({
      leaf: "new",
      count: 3,
      adopted: true,
    });
    const terminal = await f.handoff();
    terminal.release();
  },
);
it("catches up a tool round and advances past metadata without new chat messages", async () => {
  const f = await fixture();
  f.native.append("message", {
    message: {
      ...msg("", "assistant"),
      content: [
        {
          type: "toolCall",
          id: "c",
          name: "read",
          arguments: { path: "sample" },
        },
      ],
    },
  });
  f.native.append("message", {
    message: {
      ...msg("read-result", "toolResult"),
      toolCallId: "c",
      isError: true,
    },
  });
  await f.open();
  expect(restoreRecordMessages(f.chat.messages).at(-1)).toMatchObject({
    role: "tool",
    content: "read-result",
    toolCallId: "c",
    outcome: "failed",
  });
  const leaf = f.native.append("model_change", { modelId: "different" });
  await f.open();
  expect(await f.binding()).toMatchObject({ leaf, count: 4 });
  expect(f.write).toHaveBeenCalledOnce();
});
it("repairs a saved transcript whose binding write was interrupted", async () => {
  const f = await fixture();
  const before = (await f.binding())!;
  f.native.append("message", { message: msg("saved") });
  await f.open();
  expect(f.text()).toContain("saved");
  await savePiChatBinding(f.directory, before);
  f.native.append("message", { message: msg("newer", "assistant") });
  await f.open();
  expect(f.text()).toEqual(["question", "original", "saved", "newer"]);
  expect(await f.binding()).toMatchObject({ count: 4, leaf: f.native.leaf });
});
it("does not override a pending turn or active runtime and can catch up after release", async () => {
  const f = await fixture();
  f.native.append("message", { message: msg("next") });
  const release = await f.pi.packages.acquire("chat");
  try {
    expect(await f.open()).toBe("chat");
    expect(f.write).not.toHaveBeenCalled();
  } finally {
    release();
  }
  const path = join(f.directory, "yomni-pending.json");
  await writeFile(path, JSON.stringify({ inputKey: "other" }));
  expect(await f.open()).toBe("chat");
  expect(f.write).not.toHaveBeenCalled();
  await rm(path);
  await f.open();
  expect(f.text()).toContain("next");
});
it.each(["changed", "extra", "rewrite", "collision"])(
  "does not advance past %s history",
  async (mode) => {
    const f = await fixture();
    const binding = await f.binding();
    const id = f.native.append("message", { message: msg("next") });
    if (mode === "changed") f.chat.messages.splice(0, 1);
    if (mode === "extra" || mode === "collision")
      f.chat.messages.push({
        ...f.chat.messages[0]!,
        id: mode === "extra" ? "local" : "pi-" + id,
        content: "other",
      });
    if (mode === "rewrite")
      await writeFile(
        f.native.file,
        (await readFile(f.native.file, "utf8")).replace("original", "modified"),
      );
    expect(await f.open()).toBe("chat");
    expect(f.write).not.toHaveBeenCalled();
    expect(await f.binding()).toEqual(binding);
    expect(f.diagnostic).toHaveBeenCalledWith(
      "record",
      expect.objectContaining({
        operation: "cli.pi.history.catchup",
        level: "warn",
      }),
      { sessionId: "chat" },
    );
  },
);
it.each([false, true])(
  "checks the full imported transcript before upgrading a legacy link (rewritten: %s)",
  async (changed) => {
    const f = await fixture();
    const { branchHash: _, ...legacy } = (await f.binding())!;
    await savePiChatBinding(f.directory, legacy);
    if (changed)
      await writeFile(
        f.native.file,
        (await readFile(f.native.file, "utf8")).replace("original", "modified"),
      );
    f.native.append("message", { message: msg("next") });
    await f.open();
    if (changed) {
      expect(f.write).not.toHaveBeenCalled();
      expect(await f.binding()).toEqual(legacy);
    } else {
      expect(f.text()).toEqual(["question", "original", "next"]);
      expect(await f.binding()).toMatchObject({
        leaf: f.native.leaf,
        branchHash: f.native.branchHash(),
      });
    }
  },
);
it("refuses a changed message when a previously imported branch becomes active again", async () => {
  const f = await fixture();
  const append = async (id: string, parentId: string) =>
    appendFile(
      f.native.file,
      JSON.stringify({ id, parentId, type: "message", message: msg(id) }) +
        "\n",
    );
  await append("fork", f.first);
  await f.open();
  const binding = await f.binding();
  await writeFile(
    f.native.file,
    (await readFile(f.native.file, "utf8")).replace("original", "modified"),
  );
  await append("return", f.old);
  await f.open();
  expect(f.text()).toEqual(["question", "original", "fork"]);
  expect(await f.binding()).toEqual(binding);
});
it("retries revision conflicts using the current record without duplicating an imported message", async () => {
  const f = await fixture();
  f.native.append("message", { message: msg("once") });
  f.write.mockImplementationOnce(async (_, input) => {
    f.chat.messages.push(...input.appendMessages);
    f.chat.revision++;
    throw Object.assign(new Error("conflict"), { code: "CONFLICT" });
  });
  await f.open();
  expect(await f.binding()).toMatchObject({ count: 3, leaf: f.native.leaf });
  expect(f.text()).toEqual(["question", "original", "once"]);
  expect(f.write).toHaveBeenCalledOnce();
});
