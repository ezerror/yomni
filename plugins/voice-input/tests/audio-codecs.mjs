import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Opt-in real codec verification; requires an isolated Python with av==16.1.0 and numpy.
const python = process.argv[2];
if (!python)
  throw new Error("Pass the Python executable containing PyAV and NumPy.");
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const temporary = await mkdtemp(join(tmpdir(), "yomni-audio-codecs-"));
try {
  const bundle = join(temporary, "decoder.cjs");
  await build({
    entryPoints: [join(root, "src/audio-decoding.ts")],
    outfile: bundle,
    platform: "node",
    format: "cjs",
    bundle: true,
  });
  const { decodeAudioAttachment } = createRequire(import.meta.url)(bundle);
  const { runProcess } = await import("node:child_process").then(
    ({ execFile }) => ({
      runProcess: (script) =>
        new Promise((done, fail) =>
          execFile(
            python,
            ["-c", script],
            {
              windowsHide: true,
              maxBuffer: 20 * 1024 * 1024,
            },
            (error, stdout) => (error ? fail(error) : done(stdout)),
          ),
        ),
    }),
  );
  const fixtures = JSON.parse(
    await runProcess(String.raw`
import av,base64,io,json,wave,math,struct,numpy as np
rate=44100
samples=(np.sin(np.arange(rate)*2*np.pi*440/rate)*8000).astype(np.int16)
def encoded(fmt,codec):
    target=io.BytesIO()
    with av.open(target,'w',format=fmt) as container:
        stream=container.add_stream(codec,rate=rate)
        stream.layout='mono'
        frame=av.AudioFrame.from_ndarray(samples.reshape(1,-1),format='s16',layout='mono')
        frame.sample_rate=rate
        for packet in stream.encode(frame): container.mux(packet)
        for packet in stream.encode(None): container.mux(packet)
    return base64.b64encode(target.getvalue()).decode()
def wav(seconds=1):
    target=io.BytesIO()
    with wave.open(target,'wb') as writer:
        writer.setnchannels(1 if seconds>1 else 2)
        writer.setsampwidth(2)
        writer.setframerate(16000 if seconds>1 else rate)
        writer.writeframes(bytes(32000*seconds) if seconds>1 else np.column_stack((samples,samples)).astype('<i2').tobytes())
    original=target.getvalue()
    # Extra metadata before fmt: this cannot pass the microphone's fixed-header validator.
    body=original[8:12]+b'JUNK'+struct.pack('<I',4)+b'test'+original[12:]
    return base64.b64encode(b'RIFF'+struct.pack('<I',len(body))+body).decode()
print(json.dumps({'wav':wav(),'mp3':encoded('mp3','libmp3lame'),'m4a':encoded('mp4','aac'),'longWav':wav(121)}))
`),
  );
  const results = [];
  for (const format of ["wav", "mp3", "m4a"]) {
    const decoded = await decodeAudioAttachment(
      Buffer.from(fixtures[format], "base64"),
      python,
      AbortSignal.timeout(60_000),
    );
    const bytes = Buffer.from(decoded.audio, "base64");
    assert.equal(bytes.toString("ascii", 8, 12), "WAVE");
    assert.equal(bytes.readUInt32LE(24), 16000);
    assert.equal(bytes.readUInt16LE(22), 1);
    assert.equal(bytes.readUInt16LE(34), 16);
    assert.ok(Math.abs(decoded.durationSeconds - 1) < 0.1);
    assert.ok(bytes.subarray(44).some((sample) => sample !== 0));
    results.push({ format, durationSeconds: decoded.durationSeconds });
  }
  await assert.rejects(
    decodeAudioAttachment(
      Buffer.from(fixtures.longWav, "base64"),
      python,
      AbortSignal.timeout(60_000),
    ),
    /120 seconds/,
  );
  await assert.rejects(
    decodeAudioAttachment(
      Buffer.from("corrupt recording"),
      python,
      AbortSignal.timeout(60_000),
    ),
    /could not be decoded/,
  );
  const controller = new AbortController();
  const pending = decodeAudioAttachment(
    Buffer.from(fixtures.mp3, "base64"),
    python,
    controller.signal,
  );
  const timer = setTimeout(
    () => controller.abort(new Error("Codec smoke cancelled")),
    10,
  );
  try {
    await assert.rejects(pending, /Codec smoke cancelled/);
  } finally {
    clearTimeout(timer);
  }
  console.log(
    JSON.stringify({
      decoded: results,
      overDuration: "rejected",
      corrupt: "rejected",
      cancellation: "passed",
    }),
  );
} finally {
  const remainder = relative(resolve(tmpdir()), resolve(temporary));
  assert.ok(
    remainder &&
      !remainder.startsWith("..") &&
      !resolve(temporary).endsWith(":\\"),
  );
  await rm(temporary, { recursive: true, force: true });
}
