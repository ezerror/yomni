import { _electron as electron, expect } from "@playwright/test";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const data = await mkdtemp(join(tmpdir(), "modera-file-media-"));
const workspace = join(data, "workspace");
const output = resolve("artifacts/desktop/file-media-preview");
await mkdir(workspace);
await mkdir(output, { recursive: true });
const bundled = await prepareBundledPlugins(
  ["pal.file-manager"],
  join(data, "bundled-cache"),
);
await mkdir(join(data, "plugins"));
await cp(join(bundled, "file-manager"), join(data, "plugins/file-manager"), {
  recursive: true,
});
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Media acceptance",
        source: "local",
        path: workspace,
      },
    ],
  }),
);
const conversation = {
  id: randomUUID(),
  projectId: "default",
  title: "Media acceptance",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  messages: [],
};
await mkdir(join(data, "sessions/conversations"), { recursive: true });
await writeFile(
  join(data, "sessions/conversations", `${conversation.id}.json`),
  JSON.stringify(conversation),
);
await writeFile(
  join(data, "sessions/index.json"),
  JSON.stringify([conversation]),
);
const line = "THREE_MIB_EDITOR_CONTENT 0123456789 abcdefghijklmnopqrstuvwxyz\n";
await writeFile(
  join(workspace, "editable.txt"),
  line
    .repeat(Math.ceil((3 * 1024 * 1024) / line.length))
    .slice(0, 3 * 1024 * 1024),
);
await writeFile(
  join(workspace, "large.txt"),
  "FIRST_PAGE\n" +
    "large text row\n".repeat(Math.ceil((11 * 1024 * 1024) / 15)),
);
const wav = Buffer.alloc(44 + 8000 * 2);
wav.write("RIFF", 0);
wav.writeUInt32LE(wav.length - 8, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(wav.length - 44, 40);
for (let i = 0; i < 8000; i++)
  wav.writeInt16LE(
    Math.round(Math.sin((i * 2 * Math.PI * 220) / 8000) * 3000),
    44 + i * 2,
  );
await writeFile(join(workspace, "sound.wav"), wav);
const stream = "BT /F1 24 Tf 30 150 Td (PDF media acceptance) Tj ET";
const objects = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 220] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
];
let pdf = "%PDF-1.4\n";
const offsets = [0];
for (const [index, object] of objects.entries()) {
  offsets.push(Buffer.byteLength(pdf));
  pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
}
const xref = Buffer.byteLength(pdf);
pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
  .slice(1)
  .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
  .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
await writeFile(join(workspace, "document.pdf"), pdf);
await writeFile(
  join(workspace, "static.html"),
  '<h1>Static HTML acceptance</h1><p id="script-status">Script not executed</p><script>document.getElementById("script-status").textContent="SCRIPT EXECUTED"</script>',
);

let app;
let page;
let hostLogs = "";
const errors = [];
try {
  const env = {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: join(data, "plugins"),
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  console.log("Launching isolated media acceptance", data);
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr.on("data", (bytes) => {
    hostLogs += bytes.toString();
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera);
  if (
    await page.evaluate(
      async () => (await window.modera.userAccounts.session()).setupRequired,
    )
  )
    await page.evaluate(
      ({ username, password }) =>
        window.modera.userAccounts.setup({
          username,
          displayName: "Media acceptance",
          password,
        }),
      { username: `media-${randomUUID().slice(0, 8)}`, password: randomUUID() },
    );
  await expect
    .poll(() =>
      app
        .windows()
        .find((window) => window.url().endsWith("/renderer/index.html")),
    )
    .toBeTruthy();
  page = app
    .windows()
    .find((window) => window.url().endsWith("/renderer/index.html"));
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      console.error("RENDERER", message.text());
  });
  page.on("requestfailed", (request) =>
    console.error("REQUEST FAILED", request.url(), request.failure()),
  );
  const webm = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const context = canvas.getContext("2d");
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, {
      mimeType: "video/webm;codecs=vp8",
    });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise((resolve) => {
      recorder.onstop = resolve;
    });
    recorder.start();
    for (let i = 0; i < 10; i++) {
      context.fillStyle = i % 2 ? "#1464a0" : "#903d21";
      context.fillRect(0, 0, 160, 90);
      await new Promise((resolve) => setTimeout(resolve, 70));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((track) => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  await writeFile(join(workspace, "movie.webm"), Buffer.from(webm));
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.file-manager",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "pal.file-manager",
      null,
      true,
      ticket.value.token,
    );
  });
  await page
    .locator(".project-row")
    .getByRole("button", { name: "Media acceptance", exact: true })
    .first()
    .click();
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Media acceptance" })
    .first()
    .click();
  await page.locator(".panel-toggle").click();
  await page
    .getByRole("button", { name: /文件管理器|File Manager/ })
    .first()
    .click();
  const expand = page.getByRole("button", { name: "展开侧栏", exact: true });
  if (await expand.isVisible()) await expand.click();
  const panel = page
    .locator("[data-host-plugin-panel]")
    .filter({ visible: true });
  const open = async (name) => {
    await panel.getByRole("treeitem", { name, exact: true }).click();
    await expect(panel.locator(".file-pane:not([inert])")).toHaveAttribute(
      "aria-label",
      name,
    );
  };
  await open("movie.webm");
  const video = panel.locator(".file-pane:not([inert]) video");
  const videoElement = await video.elementHandle();
  await expect(video).not.toHaveAttribute("controls", "");
  await expect(panel.getByRole("group", { name: "视频播放控制" })).toBeVisible();
  await expect
    .poll(() => video.evaluate((element) => element.readyState))
    .toBeGreaterThanOrEqual(1);
  await video.evaluate(async (element) => {
    element.muted = true;
    element.loop = true;
    await element.play();
  });
  await expect
    .poll(() => video.evaluate((element) => element.currentTime))
    .toBeGreaterThan(0);
  await page.screenshot({ path: join(output, "video.png") });
  await open("sound.wav");
  await expect
    .poll(() =>
      videoElement.evaluate(
        (element) => !element.isConnected || element.paused,
      ),
    )
    .toBe(true);
  const audio = panel.locator(".file-pane:not([inert]) audio");
  const audioElement = await audio.elementHandle();
  await expect(audio).toHaveAttribute("controls", "");
  await expect
    .poll(() =>
      audio.evaluate(
        (element) => Number.isFinite(element.duration) && element.duration > 0,
      ),
    )
    .toBe(true);
  await audio.evaluate(async (element) => {
    element.loop = true;
    element.muted = true;
    await element.play();
  });
  await expect
    .poll(() => audio.evaluate((element) => element.currentTime))
    .toBeGreaterThan(0);
  await open("document.pdf");
  await expect
    .poll(() =>
      audioElement.evaluate(
        (element) => !element.isConnected || element.paused,
      ),
    )
    .toBe(true);
  const canvas = panel
    .locator(".file-pane:not([inert]) .document-pdf-page canvas")
    .first();
  await expect(canvas).toBeVisible({ timeout: 20000 });
  await expect
    .poll(() => canvas.evaluate((element) => element.width))
    .toBeGreaterThan(1);
  await expect
    .poll(() =>
      canvas.evaluate((element) => {
        const pixels = element
          .getContext("2d")
          .getImageData(0, 0, element.width, element.height).data;
        for (let i = 0; i < pixels.length; i += 4)
          if (
            pixels[i + 3] > 0 &&
            pixels[i] < 220 &&
            pixels[i + 1] < 220 &&
            pixels[i + 2] < 220
          )
            return true;
        return false;
      }),
    )
    .toBe(true);
  await page.screenshot({ path: join(output, "pdf.png") });
  await open("large.txt");
  const paged = panel.locator(".file-pane:not([inert]) .file-paged-text");
  await expect(paged).toContainText("第 1 页");
  await paged.getByRole("button", { name: "下一页" }).click();
  await expect(paged).toContainText("第 2 页");
  await paged.getByRole("button", { name: "上一页" }).click();
  await expect(paged).toContainText("第 1 页");
  await page.screenshot({ path: join(output, "large-text.png") });
  await open("editable.txt");
  await expect(
    panel.locator(".file-pane:not([inert]) .editor-host"),
  ).toBeVisible();
  await expect(panel.locator(".file-pane:not([inert])")).toContainText(
    "THREE_MIB_EDITOR_CONTENT",
  );
  await page.screenshot({ path: join(output, "editable-text.png") });
  await open("static.html");
  await panel.getByRole("button", { name: "预览", exact: true }).click();
  const iframe = panel.locator(".file-pane:not([inert]) iframe");
  await expect(iframe).toHaveAttribute("sandbox", "");
  const html = iframe.contentFrame();
  await expect(
    html.getByRole("heading", { name: "Static HTML acceptance" }),
  ).toBeVisible();
  await expect(html.locator("#script-status")).toHaveText(
    "Script not executed",
  );
  await page.screenshot({ path: join(output, "html.png") });
  expect(errors).toEqual([]);
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        data,
        assertions: [
          "locked host renderer",
          "video metadata and playback",
          "audio metadata and playback",
          "pause on switching",
          "PDF canvas",
          "11 MiB pagination",
          "3 MiB editor",
          "sandboxed static HTML without script execution",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log("File media acceptance passed", output);
} catch (error) {
  console.error(hostLogs, errors);
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(output, "failed.png") }).catch(() => {});
    console.error(
      await page
        .locator("body")
        .innerText()
        .catch(() => ""),
    );
  }
  throw error;
} finally {
  await app?.close();
}
