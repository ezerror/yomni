import declaration from "../yomni-manifest.json";
import { afterEach, expect, it, vi } from "vitest";
import { activate } from "../src/index";
import { SpeechBackend } from "../src/backend";
import { decodeAudioAttachment } from "../src/audio-decoding";

afterEach(() => vi.restoreAllMocks());

function wave(seconds = 1): Buffer {
  const bytes = Buffer.alloc(44 + seconds * 32000);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

async function plugin(values: Record<string, unknown> = {}) {
  const controller = new AbortController();
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "audio",
    signal: controller.signal,
  };
  const read = vi.fn().mockResolvedValue({ data: wave().toString("base64") });
  let contributions: Awaited<ReturnType<typeof activate>>;
  const client = {
    execute: async (id: string, input: unknown): Promise<unknown> => {
      return contributions!.commands!.find((command) => command.id === id)!
        .run!(input, {
        context,
        request: { id, locale: "en" },
        command: client,
      } as any);
    },
  };
  contributions = await activate({
    services: {
      resourceRead: {
        call: async (_method: string, input: unknown) => {
          const value = await read(input);
          return {
            bytes: Uint8Array.from(Buffer.from(value.data, "base64")),
            mimeType: "audio/wav",
          };
        },
      },
    },
    pluginId: "yomni.voice-input",
    grantedPermissions: new Set(declaration.permissions),
    storagePath: "unused",
    signal: controller.signal,
    config: { read: async () => ({ values }) },
    command: () => client,
  } as unknown as Parameters<typeof activate>[0]);
  const run = () =>
    client.execute("yomni.voice-input.transcribe-attachment", {
      attachmentId: "00000000-0000-4000-8000-000000000001",
      name: "recording.bin",
      mimeType: "audio/wav",
    });
  return { contributions, read, run, client, controller, context };
}

it("uses canonical WAV bytes even when the file extension was lost", async () => {
  const execute = vi.fn();
  const result = await decodeAudioAttachment(
    wave(0.5),
    "unused",
    new AbortController().signal,
    execute,
  );
  expect(result.durationSeconds).toBe(0.5);
  expect(execute).not.toHaveBeenCalled();
});

it("reports decoder setup, malformed content and duration errors as actionable audio messages", async () => {
  const signal = new AbortController().signal;
  const execute = vi.fn();
  execute.mockResolvedValueOnce(
    JSON.stringify({ error: "decoder-unavailable" }),
  );
  await expect(
    decodeAudioAttachment(
      Buffer.from("non-canonical-audio"),
      "python",
      signal,
      execute,
    ),
  ).rejects.toThrow("setup again");
  execute.mockResolvedValueOnce(JSON.stringify({ error: "too-long" }));
  await expect(
    decodeAudioAttachment(
      Buffer.from("non-canonical-audio"),
      "python",
      signal,
      execute,
    ),
  ).rejects.toThrow("120 seconds");
  execute.mockResolvedValueOnce(JSON.stringify({ audio: "not-a-wave" }));
  await expect(
    decodeAudioAttachment(
      Buffer.from("non-canonical-audio"),
      "python",
      signal,
      execute,
    ),
  ).rejects.toThrow("Export it as WAV, MP3, or M4A");
});

it("preserves cancellation instead of turning it into a codec error", async () => {
  const controller = new AbortController();
  const execute = vi.fn().mockImplementation(async () => {
    controller.abort(new Error("User cancelled"));
    throw controller.signal.reason;
  });
  await expect(
    decodeAudioAttachment(
      Buffer.from("non-canonical-audio"),
      "python",
      controller.signal,
      execute,
    ),
  ).rejects.toThrow("User cancelled");
});

it("returns attachment transcripts without editing the composer and rechecks resources before cache hits", async () => {
  vi.spyOn(SpeechBackend.prototype, "ready").mockResolvedValue(true);
  const transcribe = vi
    .spyOn(SpeechBackend.prototype, "transcribe")
    .mockResolvedValue("Actual speech");
  const setup = await plugin({
    recognitionModel: "zipformer-small",
    language: "en",
    threads: 4,
  });
  const result = (await setup.run()) as { text: string; warnings: string[] };
  expect(result).toMatchObject({
    text: "Actual speech",
    format: "audio",
    durationSeconds: 1,
    truncated: false,
  });
  expect(transcribe).toHaveBeenCalledWith(
    expect.any(String),
    "en",
    4,
    expect.any(AbortSignal),
    "zipformer-small",
  );
  result.warnings.push("mutated");
  expect(
    ((await setup.run()) as { warnings: string[] }).warnings,
  ).not.toContain("mutated");
  expect(transcribe).toHaveBeenCalledTimes(1);
  expect(setup.read).toHaveBeenCalledTimes(2);
  expect(setup.read).toHaveBeenCalledWith({
    path: "attachment:00000000-0000-4000-8000-000000000001",
  });
  setup.read.mockRejectedValueOnce(
    new Error("Attachment no longer authorized"),
  );
  await expect(setup.run()).rejects.toThrow("no longer authorized");
  const command = setup.contributions.commands!.find(
    (entry) => entry.id === "yomni.voice-input.transcribe-attachment",
  )!;
  expect(command.requiredPermissions).not.toContain("yomni.audio.record");
});

it("invalidates transcription cache when model settings change and rejects missing models", async () => {
  const ready = vi
    .spyOn(SpeechBackend.prototype, "ready")
    .mockResolvedValue(true);
  const transcribe = vi
    .spyOn(SpeechBackend.prototype, "transcribe")
    .mockResolvedValue("Speech");
  const values: Record<string, unknown> = { language: "en" };
  const setup = await plugin(values);
  await setup.run();
  values.language = "zh";
  await setup.run();
  expect(transcribe).toHaveBeenCalledTimes(2);
  ready.mockResolvedValue(false);
  await expect(setup.run()).rejects.toThrow("voice input setup action");
});

it("bounds transcription cache and evicts the least recently used recording", async () => {
  vi.spyOn(SpeechBackend.prototype, "ready").mockResolvedValue(true);
  const transcribe = vi
    .spyOn(SpeechBackend.prototype, "transcribe")
    .mockResolvedValue("Speech");
  const setup = await plugin();
  for (let i = 0; i < 5; i++) {
    const bytes = wave();
    bytes.writeInt16LE(i, 44);
    setup.read.mockResolvedValueOnce({ data: bytes.toString("base64") });
    await setup.run();
  }
  await setup.run();
  expect(transcribe).toHaveBeenCalledTimes(6);
});

it("offers decoder repair without disabling a prepared microphone", async () => {
  vi.spyOn(SpeechBackend.prototype, "ready").mockResolvedValue(true);
  vi.spyOn(SpeechBackend.prototype, "decoderReady").mockResolvedValue(false);
  const setup = await plugin();
  const request = { id: "voice", sessionId: "s", locale: "en" };
  expect(
    await setup.contributions.renderers![0]!.render(request, setup.context),
  ).toMatchObject({ audioInput: { ready: true } });
  const repair = setup.contributions.renderers![1]!;
  expect(repair.commands).toBeUndefined();
  expect(await repair.render(request, setup.context)).toMatchObject({
    hidden: false,
    children: [
      { type: "button", label: "Update audio decoder", action: "prepare" },
    ],
  });
  const execute = vi.spyOn(setup.client, "execute").mockResolvedValueOnce(null);
  await repair.act!({ id: "prepare" }, setup.context, request);
  expect(execute).toHaveBeenCalledWith("yomni.voice-input.install", {});
});

it("shares the recognition lock with microphone transcription and does not cache cancelled work", async () => {
  vi.spyOn(SpeechBackend.prototype, "ready").mockResolvedValue(true);
  let finish!: () => void;
  const transcribe = vi
    .spyOn(SpeechBackend.prototype, "transcribe")
    .mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return "Speech";
    });
  const setup = await plugin();
  const running = setup.run();
  await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
  await expect(
    setup.client.execute("yomni.voice-input.transcribe", {
      locale: "en",
      query: "",
      audio: { mimeType: "audio/wav", base64: wave().toString("base64") },
    }),
  ).rejects.toThrow("busy");
  setup.controller.abort(new Error("Stopped"));
  finish();
  await expect(running).rejects.toThrow("Stopped");
});
