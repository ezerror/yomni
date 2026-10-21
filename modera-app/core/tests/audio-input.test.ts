import { expect, it, vi } from "vitest";
import { ComposerRegistry } from "../packages/plugin-host/src/composer-registry";
import { UiRegistry } from "../packages/plugin-host/src/ui-registry";
import {
  encodeWave,
  captureAudio,
} from "../apps/desktop/src/renderer/src/features/plugin-ui/audio-recording";
import {
  composerDraftKey,
  readComposerDraft,
  updateComposerDraft,
  subscribeComposerDraft,
  removeComposerDraft,
} from "../apps/desktop/src/renderer/src/app/composer-draft-store";

const context = {
  projectId: "p",
  sessionId: "s",
  runId: "composer",
  signal: new AbortController().signal,
};
it("requires declared audio permissions and rejects audio sent to ordinary actions", async () => {
  const registry = new ComposerRegistry(() => true);
  const action = {
    id: "example.audio",
    title: "Audio",
    kind: "action" as const,
    requiredPermissions: [] as const,
    execute: async () => [],
  };
  expect(() =>
    registry.register(
      "example",
      [{ ...action, audioInput: { maxDurationSeconds: 120 } }],
      [],
      context.signal,
    ),
  ).toThrow("audio.record");
  registry.register("example", [action], [], context.signal);
  const audio = {
    mimeType: "audio/wav" as const,
    base64: encodeWave(new Float32Array(16000), 16000),
  };
  await expect(
    registry.call(
      action.id,
      "execute",
      { locale: "en", query: "", audio },
      context,
    ),
  ).rejects.toThrow("unavailable");
});
it("routes bounded audio only to registered execute handlers", async () => {
  const execute = vi.fn(async () => [
    { type: "insertText" as const, text: "你好" },
  ]);
  const registry = new ComposerRegistry(() => true);
  registry.register(
    "example",
    [
      {
        id: "example.audio",
        title: "Audio",
        kind: "action",
        requiredPermissions: ["pal.audio.record"],
        audioInput: { maxDurationSeconds: 120 },
        execute,
      },
    ],
    ["pal.audio.record"],
    context.signal,
  );
  const request = {
    locale: "zh",
    query: "",
    audio: {
      mimeType: "audio/wav" as const,
      base64: encodeWave(new Float32Array(16000), 16000),
    },
  };
  await expect(
    registry.call("example.audio", "execute", request, context),
  ).resolves.toEqual([{ type: "insertText", text: "你好" }]);
  await expect(
    registry.call(
      "example.audio",
      "execute",
      { ...request, audio: { ...request.audio, base64: "!".repeat(100) } },
      context,
    ),
  ).rejects.toThrow();
  expect(execute).toHaveBeenCalledTimes(1);
  await expect(
    registry.call(
      "example.audio",
      "execute",
      {
        ...request,
        audio: {
          ...request.audio,
          base64: encodeWave(new Float32Array(16000 * 121), 16000),
        },
      },
      context,
    ),
  ).rejects.toThrow();
});
it("keeps microphone UI routes owner-bound and limited to composer slots", () => {
  const registry = new UiRegistry(() => true);
  const descriptor = {
    id: "example.mic",
    slot: "pal.conversation.composer" as const,
    requiredPermissions: ["pal.audio.record" as const],
    audioInput: { contributionId: "other.transcribe" },
    render: async () => ({ title: "Mic", children: [] }),
  };
  expect(() =>
    registry.register("example", descriptor, context.signal),
  ).toThrow("audio input");
  registry.register(
    "example",
    { ...descriptor, audioInput: { contributionId: "example.transcribe" } },
    context.signal,
  );
  expect(registry.list("p")[0]?.audioInput).toEqual({
    contributionId: "example.transcribe",
  });
});

it("preserves valid preparation progress and rejects invalid totals", async () => {
  const registry = new UiRegistry(() => true);
  let total = 100;
  registry.register(
    "example",
    {
      id: "example.progress",
      slot: "pal.conversation.composer",
      requiredPermissions: ["pal.audio.record"],
      audioInput: { contributionId: "example.transcribe" },
      render: async () => ({
        title: "Audio",
        children: [],
        audioInput: {
          ready: false,
          preparing: true,
          progress: { label: "Downloading", completed: 42, total },
        },
      }),
    },
    context.signal,
  );
  const request = { id: "example.progress", sessionId: "s", locale: "en" };
  await expect(registry.request(request, context)).resolves.toMatchObject({
    audioInput: { progress: { completed: 42, total: 100 } },
  });
  total = -1;
  await expect(registry.request(request, context)).rejects.toThrow();
});
it("encodes 48 kHz capture as mono 16 kHz PCM and clips samples", () => {
  const wave = Buffer.from(
    encodeWave(new Float32Array(48000).fill(2), 48000),
    "base64",
  );
  expect(wave.length).toBe(32044);
  expect(wave.readUInt32LE(24)).toBe(16000);
  expect(wave.readInt16LE(44)).toBe(32767);
});
it("drains new samples once, retains the full recording, and reports real levels", async () => {
  const stop = vi.fn(),
    level = vi.fn();
  let processor: {
    onaudioprocess: ((event: unknown) => void) | null;
    connect: () => void;
    disconnect: () => void;
  };
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => ({ getTracks: () => [{ stop }] }),
    },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = 16000;
      destination = {};
      async resume() {}
      async close() {}
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        processor = { onaudioprocess: null, connect() {}, disconnect() {} };
        return processor;
      }
    },
  );
  try {
    const recording = await captureAudio(120, () => {}, level);
    const feed = (value: number) =>
      processor.onaudioprocess!({
        inputBuffer: {
          getChannelData: () => new Float32Array(4096).fill(value),
        },
      });
    feed(0.1);
    expect(Buffer.from(recording.drain(), "base64").length).toBe(44 + 8192);
    expect(recording.drain()).toBe("");
    feed(0.2);
    expect(Buffer.from(recording.drain(), "base64").readInt16LE(44)).toBe(6553);
    expect(Buffer.from(recording.finish(), "base64").length).toBe(44 + 16384);
    expect(level.mock.calls[1]![0]).toBe(1);
    expect(stop).toHaveBeenCalledOnce();
    expect(recording.drain()).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});
it("limits incremental requests to audio actions and requires chunk ordering metadata", async () => {
  const registry = new ComposerRegistry(() => true);
  const execute = vi.fn(async () => []);
  registry.register(
    "example",
    [
      {
        id: "example.audio",
        title: "Audio",
        kind: "action",
        requiredPermissions: ["pal.audio.record"],
        audioInput: { maxDurationSeconds: 120 },
        execute,
      },
      {
        id: "example.ordinary",
        title: "Ordinary",
        kind: "action",
        requiredPermissions: [],
        execute,
      },
    ],
    ["pal.audio.record"],
    context.signal,
  );
  const request = {
    locale: "en",
    query: "",
    audioSession: {
      id: "08d49b2f-1c7c-43ae-a35c-a0a1d6ae2827",
      operation: "close" as const,
    },
  };
  await expect(
    registry.call("example.audio", "execute", request, context),
  ).resolves.toEqual([]);
  await expect(
    registry.call("example.ordinary", "execute", request, context),
  ).rejects.toThrow("unavailable");
  await expect(
    registry.call(
      "example.audio",
      "execute",
      {
        ...request,
        audioSession: { ...request.audioSession, operation: "chunk" },
      },
      context,
    ),
  ).rejects.toThrow("sequence");
  await expect(
    registry.call(
      "example.audio",
      "execute",
      { ...request, audioTask: "polish" },
      context,
    ),
  ).rejects.toThrow("close");
});
it("releases microphone tracks when AudioContext initialization fails", async () => {
  const stop = vi.fn();
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => ({ getTracks: () => [{ stop }] }),
    },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      constructor() {
        throw new Error("Audio unavailable");
      }
    },
  );
  try {
    await expect(captureAudio(120, () => {})).rejects.toThrow(
      "Audio unavailable",
    );
    expect(stop).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
it("notifies the active draft and rejects edits after conversation deletion", () => {
  const key = composerDraftKey("audio-tests", "s");
  const notify = vi.fn();
  const unsubscribe = subscribeComposerDraft(key, notify);
  updateComposerDraft(key, { input: "Existing draft" });
  expect(notify).toHaveBeenCalledOnce();
  expect(readComposerDraft(key).input).toBe("Existing draft");
  removeComposerDraft("audio-tests", "s");
  expect(updateComposerDraft(key, { input: "Late transcription" })).toBe(false);
  unsubscribe();
});
