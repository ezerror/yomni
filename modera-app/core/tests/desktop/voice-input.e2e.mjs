import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";

// Opt-in: an already-installed model cache is required. No user microphone or cloud model.
// node core/tests/desktop/voice-input.e2e.mjs <cache-directory>
const cache = process.argv[2] && resolve(process.argv[2]);
if (!cache) throw new Error("Provide an installed local speech model cache");
const artifacts = resolve("artifacts/voice-input");
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "desktop-profile-"));
const storage = join(data, "plugin-storage", "modera.voice-input");
await mkdir(storage, { recursive: true });
await symlink(cache, join(storage, "sensevoice"), "junction");
const source = process.env.VOICE_MODEL_SOURCE ?? "hf-mirror.com";
const fixture = await fetch(
  `https://${source}/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365bae/test_wavs/zh.wav`,
  { signal: AbortSignal.timeout(30000) },
);
if (!fixture.ok)
  throw new Error(`Audio fixture unavailable: ${fixture.status}`);
const raw = Buffer.from(await fixture.arrayBuffer()).toString("base64");
const normalized = execFileSync(
  join(cache, "venv/Scripts/python.exe"),
  [
    "-c",
    "import sys,base64,io,wave; w=wave.open(io.BytesIO(base64.b64decode(sys.stdin.read()))); b=io.BytesIO(); o=wave.open(b,'wb'); o.setparams(w.getparams()); o.writeframes(w.readframes(w.getnframes())); o.close(); print(base64.b64encode(b.getvalue()).decode())",
  ],
  { input: raw, encoding: "utf8", windowsHide: true },
).trim();
const pcm = Buffer.from(normalized, "base64");
const samples = Array.from(
  { length: (pcm.length - 44) / 2 },
  (_, index) => pcm.readInt16LE(44 + index * 2) / 32768,
);
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await expect(page.locator(".composer textarea")).toBeVisible();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, bundledPluginPath("voice-input"));
  await page.evaluate(async () => {
    const imported = await window.modera.plugins.importDirectory();
    if (!imported.ok) throw Error(JSON.stringify(imported));
    const config = await window.modera.plugins.config(
      "modera.voice-input",
      null,
    );
    if (!config.ok) throw Error(JSON.stringify(config));
    const saved = await window.modera.plugins.saveConfig({
      id: "modera.voice-input",
      projectId: null,
      revision: config.value.revision,
      overrides: {
        recognitionModel: "sensevoice",
        realtime: true,
        streamingModel: "zipformer-small",
        textCleanup: "basic",
        threads: 1,
      },
    });
    if (!saved.ok) throw Error(JSON.stringify(saved));
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.voice-input",
      null,
      true,
    );
    if (!ticket.ok) throw Error(JSON.stringify(ticket));
    const enabled = await window.modera.plugins.setEnabled(
      "modera.voice-input",
      null,
      true,
      ticket.value.token,
    );
    if (!enabled.ok) throw Error(JSON.stringify(enabled));
  });
  await page.evaluate((samples) => {
    window.audioFixture = { stopped: 0, finished: false };
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: async () => ({
          getTracks: () => [{ stop: () => window.audioFixture.stopped++ }],
        }),
      },
    });
    window.AudioContext = class {
      sampleRate = 16000;
      destination = {};
      timer;
      async resume() {}
      async close() {
        clearInterval(this.timer);
      }
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        const processor = {
          onaudioprocess: null,
          connect() {},
          disconnect() {},
        };
        let offset = 0;
        this.timer = setInterval(() => {
          const part = Float32Array.from(samples.slice(offset, offset + 4096));
          offset += part.length;
          if (part.length)
            processor.onaudioprocess?.({
              inputBuffer: { getChannelData: () => part },
            });
          if (offset >= samples.length) {
            window.audioFixture.finished = true;
            clearInterval(this.timer);
          }
        }, 200);
        return processor;
      }
    };
  }, samples);
  const input = page.locator(".composer textarea");
  await input.fill("保留原有输入");
  await page.getByRole("button", { name: "语音输入", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "停止录音", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".composer-voice-text")).not.toHaveText("", {
    timeout: 15000,
  });
  await expect(input).toHaveValue("保留原有输入");
  await page.screenshot({ path: join(artifacts, "desktop-recording.png") });
  await expect
    .poll(() => page.evaluate(() => window.audioFixture.finished), {
      timeout: 15000,
    })
    .toBe(true);
  await page.getByRole("button", { name: "停止录音", exact: true }).click();
  await expect(page.locator(".plugin-audio-phase")).toHaveText("正在转写");
  await page.screenshot({ path: join(artifacts, "desktop-transcribing.png") });
  await expect(input).toHaveValue(/保留原有输入\n.+[\u3400-\u9fff]/, {
    timeout: 30000,
  });
  await expect(page.locator(".composer-voice-draft")).toHaveCount(0);
  expect(await page.evaluate(() => window.audioFixture.stopped)).toBe(1);
  const text = await input.inputValue();
  await writeFile(
    join(artifacts, "desktop-result.json"),
    JSON.stringify(
      {
        text,
        profile: data,
        recognitionModel: "sensevoice",
        streamingModel: "zipformer-small",
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: production Electron, imported voice-input plugin, real local streaming and final recognition, host IPC, draft insertion and microphone cleanup",
    artifacts,
  );
} finally {
  await app?.close();
}
