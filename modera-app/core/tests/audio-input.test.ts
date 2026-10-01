import { expect, it, vi } from "vitest";
import { ComposerRegistry } from "../packages/plugin-host/src/composer-registry";
import { UiRegistry } from "../packages/plugin-host/src/ui-registry";
import { encodeWave, captureAudio } from "../apps/desktop/src/renderer/src/features/plugin-ui/audio-recording";
import { composerDraftKey, readComposerDraft, updateComposerDraft, subscribeComposerDraft, removeComposerDraft } from "../apps/desktop/src/renderer/src/app/composer-draft-store";

const context = { projectId: "p", sessionId: "s", runId: "composer", signal: new AbortController().signal };
it("requires declared audio permissions and rejects audio sent to ordinary actions", async () => {
  const registry = new ComposerRegistry(() => true);
  const action = { id: "example.audio", title: "Audio", kind: "action" as const, requiredPermissions: [] as const, execute: async () => [] };
  expect(() => registry.register("example", [{ ...action, audioInput: { maxDurationSeconds: 120 } }], [], context.signal)).toThrow("audio.record");
  registry.register("example", [action], [], context.signal);
  const audio = { mimeType: "audio/wav" as const, base64: encodeWave(new Float32Array(16000), 16000) };
  await expect(registry.call(action.id, "execute", { locale: "en", query: "", audio }, context)).rejects.toThrow("unavailable");
});
it("routes bounded audio only to registered execute handlers", async () => {
  const execute = vi.fn(async () => [{ type: "insertText" as const, text: "你好" }]);
  const registry = new ComposerRegistry(() => true);
  registry.register("example", [{ id: "example.audio", title: "Audio", kind: "action", requiredPermissions: ["audio.record"], audioInput: { maxDurationSeconds: 120 }, execute }], ["audio.record"], context.signal);
  const request = { locale: "zh", query: "", audio: { mimeType: "audio/wav" as const, base64: encodeWave(new Float32Array(16000), 16000) } };
  await expect(registry.call("example.audio", "execute", request, context)).resolves.toEqual([{ type: "insertText", text: "你好" }]);
  await expect(registry.call("example.audio", "execute", { ...request, audio: { ...request.audio, base64: "!".repeat(100) } }, context)).rejects.toThrow();
  expect(execute).toHaveBeenCalledTimes(1);
  await expect(registry.call("example.audio", "execute", { ...request, audio: { ...request.audio, base64: encodeWave(new Float32Array(16000 * 121), 16000) } }, context)).rejects.toThrow();
});
it("keeps microphone UI routes owner-bound and limited to composer slots", () => {
  const registry = new UiRegistry(() => true);
  const descriptor = { id: "example.mic", slot: "conversation.composer" as const, requiredPermissions: ["audio.record" as const], audioInput: { contributionId: "other.transcribe" }, render: async () => ({ title: "Mic", children: [] }) };
  expect(() => registry.register("example", descriptor, context.signal)).toThrow("audio input");
  registry.register("example", { ...descriptor, audioInput: { contributionId: "example.transcribe" } }, context.signal);
  expect(registry.list("p")[0]?.audioInput).toEqual({ contributionId: "example.transcribe" });
});

it("preserves valid preparation progress and rejects invalid totals", async () => {
  const registry = new UiRegistry(() => true);
  let total = 100;
  registry.register("example", {
    id: "example.progress", slot: "conversation.composer", requiredPermissions: ["audio.record"],
    audioInput: { contributionId: "example.transcribe" },
    render: async () => ({ title: "Audio", children: [], audioInput: { ready: false, preparing: true, progress: { label: "Downloading", completed: 42, total } } }),
  }, context.signal);
  const request = { id: "example.progress", sessionId: "s", locale: "en" };
  await expect(registry.request(request, context)).resolves.toMatchObject({ audioInput: { progress: { completed: 42, total: 100 } } });
  total = -1;
  await expect(registry.request(request, context)).rejects.toThrow();
});
it("encodes 48 kHz capture as mono 16 kHz PCM and clips samples", () => {
  const wave = Buffer.from(encodeWave(new Float32Array(48000).fill(2), 48000), "base64");
  expect(wave.length).toBe(32044);
  expect(wave.readUInt32LE(24)).toBe(16000);
  expect(wave.readInt16LE(44)).toBe(32767);
});
it("releases microphone tracks when AudioContext initialization fails", async () => {
  const stop = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } });
  vi.stubGlobal("AudioContext", class { constructor() { throw new Error("Audio unavailable"); } });
  try { await expect(captureAudio(120, () => {})).rejects.toThrow("Audio unavailable"); expect(stop).toHaveBeenCalledOnce(); }
  finally { vi.unstubAllGlobals(); }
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
