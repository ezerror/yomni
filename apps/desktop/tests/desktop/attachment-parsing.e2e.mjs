import { _electron as electron, expect } from "@playwright/test";
import { enableDefaultAgent } from "./agent-runtime.mjs";
import { createServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  copyFile,
  readFile,
  writeFile,
  symlink,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build } from "esbuild";

// Opt-in real speech acceptance. All model requests are sent only to the local fixture server.
const root = resolve(import.meta.dirname, "../..");
const repository = resolve(root, "../..");
const modelDirectory =
  process.env.YOMNI_TEST_SPEECH_MODEL_DIR ??
  process.env.PAL_TEST_SPEECH_MODEL_DIR;
const speechVenv =
  process.env.YOMNI_TEST_SPEECH_VENV ?? process.env.PAL_TEST_SPEECH_VENV;
const audioFixture =
  process.env.YOMNI_TEST_AUDIO_FIXTURE ?? process.env.PAL_TEST_AUDIO_FIXTURE;
const pluginsDirectory =
  process.env.YOMNI_TEST_PLUGINS_DIR ?? process.env.PAL_TEST_PLUGINS_DIR;
assert.ok(
  modelDirectory && speechVenv && audioFixture && pluginsDirectory,
  "Set YOMNI_TEST_SPEECH_MODEL_DIR, YOMNI_TEST_SPEECH_VENV, YOMNI_TEST_AUDIO_FIXTURE and YOMNI_TEST_PLUGINS_DIR.",
);
const artifacts = join(
  root,
  "artifacts/desktop",
  `attachment-parsing-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const speech = join(data, "data/plugins/storage/pal.voice-input/sensevoice");
await mkdir(speech, { recursive: true });
for (const file of ["model.int8.onnx", "tokens.txt", "ready"])
  await copyFile(join(modelDirectory, file), join(speech, file));
await symlink(
  resolve(speechVenv),
  join(speech, "venv"),
  process.platform === "win32" ? "junction" : "dir",
);
const fixtureModule = join(artifacts, "attachment-files.cjs");
await build({
  entryPoints: [join(root, "tests/attachment-files.ts")],
  outfile: fixtureModule,
  bundle: true,
  platform: "node",
  format: "cjs",
});
const { makePdf } = createRequire(import.meta.url)(fixtureModule);
const XLSX = createRequire(join(repository, "plugins/filesystem/package.json"))(
  "xlsx",
);
const workbook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(
  workbook,
  XLSX.utils.aoa_to_sheet([
    ["Item", "Amount"],
    ["Attachment fixture", 42],
  ]),
  "Budget",
);
XLSX.utils.book_append_sheet(
  workbook,
  XLSX.utils.aoa_to_sheet([["Note"], ["Second sheet verified"]]),
  "Notes",
);
const spreadsheet = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
const pdfPath = join(artifacts, "evidence.pdf");
await writeFile(pdfPath, makePdf("PDF attachment evidence verified"));
const audio = await readFile(audioFixture);
const evidence = [];
const requests = [];
let attachments;
let mainCalls = 0;
const server = createServer(async (request, response) => {
  if (request.url === "/v1/models") {
    response.end(JSON.stringify({ data: [{ id: "attachment-fixture" }] }));
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  try {
    const input = JSON.parse(body);
    const messages = input.messages ?? [];
    const user = messages.findLast((message) => message.role === "user");
    const content =
      typeof user?.content === "string"
        ? user.content
        : JSON.stringify(user?.content);
    const match = content?.match(/\[User files:[^\n]*\]\n(\[[^\n]+\])/);
    const files = match ? JSON.parse(match[1]) : [];
    const tools = messages.filter((message) => message.role === "tool");
    const delta = {};
    if (
      files.length === 3 &&
      input.tools?.some((tool) => tool.function?.name === "attachment_read")
    ) {
      attachments = files;
      mainCalls++;
      requests.push({ files, toolResults: tools });
      for (const tool of tools) {
        if (!evidence.some((item) => item.callId === tool.tool_call_id)) {
          let value;
          try {
            value = JSON.parse(tool.content);
          } catch {
            value = { error: tool.content };
          }
          evidence.push({ callId: tool.tool_call_id, ...value });
        }
      }
      if (tools.length < files.length) {
        const index = tools.length;
        delta.tool_calls = [
          {
            index: 0,
            id: `attachment-${index}`,
            type: "function",
            function: {
              name: "attachment_read",
              arguments: JSON.stringify({ attachmentId: files[index].id }),
            },
          },
        ];
      } else {
        delta.content = evidence.every(
          (item) => !item.error && typeof item.content === "string",
        )
          ? `Attachment parsing verified: PDF, spreadsheet and speech.\n\n${evidence.find((item) => item.format === "audio")?.content ?? ""}`
          : "Attachment fixture failed. Inspect the actual tool results.";
      }
    } else delta.content = "Attachment acceptance fixture";
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
    );
  } catch (error) {
    response.writeHead(500);
    response.end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let application, page;
const errors = [];
let processLog = "";
try {
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: data,
    YOMNI_DATA_DIR: data,
    YOMNI_PLUGINS_DIR: resolve(pluginsDirectory),
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: resolve(pluginsDirectory),
    YOMNI_DEFAULT_CONFIG: join(root, "config/default.yml"),
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  application = await electron.launch({
    args: [join(root, "tests/desktop/bootstrap.mjs")],
    env,
    timeout: 60000,
  });
  application.process().stderr?.on("data", (chunk) => {
    processLog += chunk;
  });
  application.process().stdout?.on("data", (chunk) => {
    processLog += chunk;
  });
  page = await application.firstWindow();
  page.setDefaultTimeout(30000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.pal?.models);
  await page.evaluate(async () => {
    const session = await window.pal.userAccounts.session();
    if (session.setupRequired)
      await window.pal.userAccounts.setup({
        username: "attachment-fixture",
        displayName: "Attachment fixture",
        password: "isolated-fixture-only-7291",
      });
  });
  await expect
    .poll(
      async () => {
        for (const candidate of application.windows()) {
          if (
            await candidate
              .locator(".composer")
              .count()
              .catch(() => 0)
          ) {
            page = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 60000 },
    )
    .toBe(true);
  page.setDefaultTimeout(30000);
  console.log("Attachment fixture: isolated workspace ready");
  await enableDefaultAgent(application, page);
  const pluginSnapshot = await page.evaluate(() =>
    window.pal.plugins.list("default"),
  );
  await writeFile(
    join(artifacts, "plugins.json"),
    JSON.stringify(pluginSnapshot, null, 2),
  );
  const voice = pluginSnapshot.plugins?.find(
    (entry) => entry.manifest?.id === "pal.voice-input",
  );
  console.log(
    "Attachment fixture voice state",
    JSON.stringify({
      state: voice?.state,
      error: voice?.error,
      enabled: voice?.effectiveEnabled,
    }),
  );
  assert.equal(voice?.state, "active", voice?.error);
  await page.evaluate(async (baseUrl) => {
    localStorage.setItem("pal.locale", "en");
    await window.pal.models.saveProfile({
      name: "Attachment fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "attachment-fixture",
      models: ["attachment-fixture"],
      apiKey: "local-fixture-only",
    });
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  await page.waitForFunction(
    () => !!document.querySelector(".composer textarea"),
  );
  const composer = page.locator(".composer textarea").first();
  console.log("Attachment fixture: model configured");
  await application.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, pdfPath);
  await page.locator(".composer-utility-menu > summary").click();
  await page
    .locator(".composer-utility-popover button")
    .filter({ hasText: /Add attachments|添加附件/ })
    .click();
  await expect(page.locator(".attachment-chip")).toHaveCount(1);
  await composer.evaluate(
    (element, payload) => {
      const clipboardData = new DataTransfer();
      for (const file of payload) {
        const bytes = Uint8Array.from(atob(file.data), (character) =>
          character.charCodeAt(0),
        );
        clipboardData.items.add(
          new File([bytes], file.name, { type: "application/octet-stream" }),
        );
      }
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        }),
      );
    },
    [
      { name: "report.xlsx.bin", data: spreadsheet.toString("base64") },
      { name: "audio.bin", data: audio.toString("base64") },
    ],
  );
  await expect(page.locator(".attachment-chip")).toHaveCount(3);
  console.log("Attachment fixture: three files imported");
  await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((item) =>
      item.isVisible(),
    );
    window?.focus();
  });
  await composer.fill(
    "Read these three attachments and verify their contents.",
  );
  await composer.press("Enter");
  const deadline = Date.now() + 180000;
  while (
    Date.now() < deadline &&
    !(await page
      .getByText("Attachment parsing verified: PDF, spreadsheet and speech.", {
        exact: false,
      })
      .isVisible()
      .catch(() => false))
  ) {
    const approve = page
      .getByRole("button", { name: /^(Allow|Allow once|允许|允许本次)$/ })
      .first();
    if (await approve.isVisible().catch(() => false)) await approve.click();
    await page.evaluate(async () => {
      // Fixture-only consent through the real approval endpoint. Native focus can hide this modal
      // when another desktop window is active; never change the user's production approval mode.
      for (const interaction of await window.pal.publicHost.list()) {
        if (
          interaction.owner === "pal.host" &&
          interaction.source === "host.provider-approval" &&
          interaction.kind === "approval" &&
          interaction.choices?.some((choice) => choice.id === "once") &&
          /Extract attachment text|Transcribe audio attachments/.test(
            interaction.title ?? "",
          )
        )
          await window.pal.publicHost.respond(interaction.id, "once");
      }
    });
    await page.waitForTimeout(250);
  }
  await expect(
    page.getByText(
      "Attachment parsing verified: PDF, spreadsheet and speech.",
      { exact: false },
    ),
  ).toBeVisible();
  assert.equal(evidence.length, 3);
  assert.ok(
    evidence.some((item) =>
      JSON.stringify(item).includes("PDF attachment evidence verified"),
    ),
  );
  assert.ok(
    evidence.some(
      (item) =>
        JSON.stringify(item).includes("Second sheet verified") &&
        JSON.stringify(item).includes("42"),
    ),
  );
  assert.ok(
    evidence.some((item) => /明天上午9点开会/u.test(JSON.stringify(item))),
  );
  assert.deepEqual(
    evidence.map((item) => item.format),
    ["pdf", "xlsx", "audio"],
  );
  assert.ok(evidence.every((item) => !item.error && !("path" in item)));
  assert.deepEqual(
    attachments.map((item) => item.name).sort(),
    ["audio.bin", "evidence.pdf", "report.xlsx.bin"].sort(),
  );
  assert.equal(
    attachments.find((item) => item.name === "audio.bin").mimeType,
    "audio/wav",
  );
  assert.equal(
    attachments.find((item) => item.name === "report.xlsx.bin").mimeType,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  const activity = page.locator(".mu-agent-activity-toggle").last();
  if ((await activity.getAttribute("aria-expanded")) === "false")
    await activity.click();
  const timeline = page.locator(".tool-timeline > summary").last();
  if ((await timeline.getAttribute("aria-expanded")) === "false")
    await timeline.click();
  const results = page.locator(".mu-tool-execution-summary");
  await expect(results).toHaveCount(3);
  if ((await results.last().getAttribute("aria-expanded")) === "false")
    await results.last().click();
  for (const mode of ["dark", "light"]) {
    await page
      .getByRole("button", { name: /^(Account menu|账户菜单)$/ })
      .click();
    await page.getByRole("menuitem", { name: /^(Appearance|外观)$/ }).hover();
    await page
      .getByRole("menuitem", { name: /^(Color mode|明暗模式)$/ })
      .hover();
    await page
      .getByRole("menuitem", {
        name: mode === "dark" ? /^(Dark|深色)$/ : /^(Light|浅色)$/,
      })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(artifacts, `${mode}-attachments.png`) });
  }
  await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((window) =>
      window.isVisible(),
    );
    window.setMinimumSize(640, 480);
    window.setSize(760, 760);
  });
  await page.waitForTimeout(500);
  const send = page.locator(".composer-utility-menu > summary");
  await send.hover();
  await expect(page.locator(".mu-tooltip").last()).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(artifacts, "narrow-tooltip.png") });
  await page.keyboard.press("Escape");
  await expect(page.locator(".mu-tooltip")).toHaveCount(0);
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "evidence.json"),
    JSON.stringify({ mainCalls, attachments, evidence, errors }, null, 2),
  );
  console.log(
    JSON.stringify({
      passed: true,
      artifacts,
      profile: data,
      mainCalls,
      formats: evidence.map((item) => item.format),
    }),
  );
} catch (error) {
  if (page) {
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
    await writeFile(
      join(artifacts, "failure.txt"),
      (await page
        .locator("body")
        .innerText()
        .catch(() => "")) +
        "\n" +
        String(error),
    );
  }
  await writeFile(join(artifacts, "process.log"), processLog);
  await writeFile(
    join(artifacts, "evidence.json"),
    JSON.stringify(
      { mainCalls, attachments, evidence, errors, requests },
      null,
      2,
    ),
  );
  console.error("Attachment acceptance artifacts:", artifacts);
  throw error;
} finally {
  await application?.close();
  await new Promise((done) => server.close(done));
}
