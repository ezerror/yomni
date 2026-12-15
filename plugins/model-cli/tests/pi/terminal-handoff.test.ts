import { appendFile, mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentEvent, ChatMessage, ModelRequest, PluginContext, ServiceCallContext } from "@yomni/contracts";
import type { ConversationRecordMessage } from "@yomni/contracts/conversation-records";
import { recordMessages, restoreRecordMessages } from "@yomni/plugin-sdk/conversation-records";
import { expect, it } from "vitest";
import { toNative, historyKey } from "../../src/pi/native-messages";
import { NativePiRuntime } from "../../src/pi/native-runtime";
import { PiPackageStore } from "../../src/pi/package-store";
import { PiSessionFile, piConversationDirectory, readPiChatBinding, savePiChatBinding } from "../../src/pi/session-file";
import { preparePiHandoff } from "../../src/pi/terminal-handoff";
import { piStoragePath } from "../../src/pi/storage";
import { externalPi } from "./native-fixture";

it("seeds one native Pi session for a conversation started in Terminal", async () => {
  const storage = await mkdtemp(join(tmpdir(), "yomni-pi-terminal-first-"));
  const sessionId = "terminal-first";
  const signal = new AbortController().signal;
  let record = { id: sessionId, revision: 1, messages: [] as readonly ConversationRecordMessage[] };
  const host = {
    storagePath: storage,
    signal,
    services: {
      workspaceContext: { call: async () => ({ path: storage }) },
      recordsQuery: { call: async () => record },
      recordsWrite: { call: async (_method: string, input: { appendMessages: readonly ConversationRecordMessage[] }) => {
        record = { ...record, revision: record.revision + 1, messages: [...record.messages, ...input.appendMessages] };
        return record;
      } },
    },
  } as unknown as PluginContext;
  const packages = new PiPackageStore(join(storage, "native"), async () => externalPi);
  const context: ServiceCallContext = { caller: "yomni.terminal", depth: 0, signal, sessionId };
  try {
    const terminal = await preparePiHandoff(host, context, packages);
    try {
      const file = PiSessionFile.open(terminal.file);
      expect(file.leaf).toBeNull();
      file.append("message", { message: toNative({ id: "terminal-user", role: "user", content: "first terminal prompt", createdAt: new Date().toISOString() }) });
      await terminal.sync();
      expect(record.messages.map(({ content }) => content)).toEqual(["first terminal prompt"]);
      expect(await readPiChatBinding(terminal.directory)).toMatchObject({ file: terminal.file, leaf: file.leaf });
    } finally {
      terminal.release();
    }
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
});

it("adopts previous Pi data and resumes its original session across Terminal and external Pi RPC", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-pi-handoff-"));
  const pluginStorage = join(root, "yomni.model-cli");
  const legacyStorage = join(root, "yomni.pi-agent");
  expect(await piStoragePath(pluginStorage)).toBe(join(pluginStorage, "pi"));
  await mkdir(join(legacyStorage, "native"), { recursive: true });
  await writeFile(join(legacyStorage, "native", "settings.json"), '{"packages":["npm:existing-extension"]}');
  const storage = await piStoragePath(pluginStorage);
  expect(storage).toBe(legacyStorage);
  const signal = new AbortController().signal;
  const sessionId = "test-conversation" as ModelRequest["sessionId"];
  const messages = (id: string, role: ChatMessage["role"], content: string): ChatMessage => ({
    id, role, content, createdAt: new Date().toISOString(),
  });
  const chat = [
    messages("question", "user", "first question from Chat"),
    messages("answer", "assistant", "first answer from Chat"),
  ];
  let transcript: readonly ConversationRecordMessage[] = recordMessages(chat);
  let revision = 1;
  const record = () => ({ id: sessionId, revision, messages: transcript });
  const host = {
    storagePath: pluginStorage,
    signal,
    services: {
      recordsQuery: { call: async () => record() },
      recordsWrite: {
        call: async (_method: string, input: { expectedRevision: number; appendMessages: readonly ConversationRecordMessage[] }) => {
          expect(input.expectedRevision).toEqual(revision);
          transcript = [...transcript, ...input.appendMessages];
          revision++;
          return record();
        },
      },
    },
  } as unknown as PluginContext;
  const packages = new PiPackageStore(join(storage, "native"), async () => externalPi, () => join(root, "cli-home"));
  await writeFile(join(storage, "native", "settings.json"), '{"packages":[]}');
  const directory = piConversationDirectory(storage, sessionId);
  const workspacePath = join(root, "project");
  await mkdir(directory, { recursive: true });
  await mkdir(workspacePath);
  try {
    const file = PiSessionFile.create(workspacePath, directory);
    for (const message of chat) file.append("message", { message: toNative(message) });
    await savePiChatBinding(directory, {
      file: file.file,
      cwd: workspacePath,
      count: chat.length,
      leaf: file.leaf,
      history: historyKey(chat),
    });

    const context: ServiceCallContext = { caller: "yomni.model-cli", depth: 0, signal, sessionId };
    const terminal = await preparePiHandoff(host, context, packages, storage);
    try {
      expect(terminal.file).toBe(await realpath(file.file));
      await expect(packages.acquire(sessionId)).rejects.toThrow(/finish/);
      file.append("message", { message: toNative(messages("tui-user", "user", "terminal question")) });
      await appendFile(file.file, JSON.stringify({
        type: "message", id: "abandoned", parentId: file.leaf, timestamp: new Date().toISOString(),
        message: toNative(messages("old", "assistant", "discarded reply")),
      }) + "\n");
      file.append("message", { message: toNative(messages("tui-assistant", "assistant", "terminal answer")) });
      await Promise.all([terminal.sync(), terminal.sync()]);
      expect(transcript.map(({ content }) => content)).toEqual([
        "first question from Chat", "first answer from Chat", "terminal question", "terminal answer",
      ]);
      expect(revision).toBe(2);
    } finally {
      terminal.release();
    }

    const events: AgentEvent[] = [];
    let inferenceHistory: string[] | undefined;
    const runtime = new NativePiRuntime({
      model: {
        async *stream(input) {
          inferenceHistory = input.messages.map(({ content }) => content);
          yield { type: "text-delta", text: "reply after returning" };
          yield { type: "completed" };
        },
      },
    }, {
      storage,
      assets: resolve("assets/pi"),
      packages,
      approve: async () => false,
      interaction: async () => undefined,
    });
    for await (const event of runtime.run({
      sessionId,
      runId: "test-resume" as ModelRequest["runId"],
      signal,
      workspacePath,
      messages: [...restoreRecordMessages(transcript), messages("again", "user", "back in Chat")],
      tools: [],
    })) events.push(event);
    expect(events.some(({ type }) => type === "completed")).toBe(true);
    expect(inferenceHistory).not.toContain("discarded reply");
    expect(inferenceHistory).toEqual(expect.arrayContaining([
      "first question from Chat", "terminal question", "terminal answer", "back in Chat",
    ]));
    expect(await realpath((await readPiChatBinding(directory))!.file)).toBe(await realpath(file.file));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
