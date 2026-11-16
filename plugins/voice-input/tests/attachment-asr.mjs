import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Opt-in read-only model check: <existing SenseVoice directory> <isolated Python> <speech fixture>.
// The isolated Python must contain sherpa-onnx, numpy and av. No downloads or setup are performed here.
const [modelDirectory, python, fixture] = process.argv.slice(2);
if (!modelDirectory || !python || !fixture)
  throw new Error(
    "Pass an existing SenseVoice model directory, isolated Python executable, and speech fixture.",
  );
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const temporary = await mkdtemp(join(tmpdir(), "yomni-attachment-asr-"));
try {
  const bundle = join(temporary, "speech.cjs");
  await build({
    stdin: {
      contents: `export { SpeechBackend } from ${JSON.stringify(join(root, "src/backend.ts"))}; export { decodeAudioAttachment } from ${JSON.stringify(join(root, "src/audio-decoding.ts"))};`,
      resolveDir: root,
      loader: "ts",
    },
    outfile: bundle,
    platform: "node",
    format: "cjs",
    bundle: true,
  });
  const { SpeechBackend, decodeAudioAttachment } = createRequire(
    import.meta.url,
  )(bundle);
  const backend = new SpeechBackend(resolve(modelDirectory));
  // Keep inference in the disposable runtime while reading model files in place.
  Object.defineProperty(backend, "python", { value: resolve(python) });
  assert.equal(
    await backend.ready("sensevoice"),
    true,
    "Expected an already installed SenseVoice model",
  );
  const signal = AbortSignal.timeout(180_000);
  const decoded = await decodeAudioAttachment(
    await readFile(fixture),
    python,
    signal,
  );
  const text = await backend.transcribe(
    decoded.audio,
    "zh",
    2,
    signal,
    "sensevoice",
  );
  assert.ok(
    /[\u3400-\u9fff]/u.test(text),
    "Expected a Chinese speech transcript",
  );
  assert.ok(!text.includes("\ufffd"), "Transcript must preserve Unicode");
  console.log(
    JSON.stringify({ durationSeconds: decoded.durationSeconds, text }),
  );
} finally {
  const remainder = relative(resolve(tmpdir()), resolve(temporary));
  assert.ok(remainder && !remainder.startsWith(".."));
  await rm(temporary, { recursive: true, force: true });
}
