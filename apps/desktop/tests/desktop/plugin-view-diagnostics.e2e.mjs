import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect as baseExpect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { readDiagnosticArchive } from "./local-conversation-lock.mjs";
import { localTerminalEnvironment } from "./local-terminal-environment.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const expect = baseExpect.configure({ timeout: 18000 });
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = resolve(
  process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop"),
);
await mkdir(artifacts, { recursive: true });
const output = await mkdtemp(join(artifacts, "plugin-view-"));
console.log(output);
const profile = join(output, "profile");
const workspace = join(output, "Test project");
await mkdir(workspace);
const configPath = join(output, "config.yml");
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const env = await localTerminalEnvironment({
  output,
  profile,
  plugins,
  configPath,
});

const app = await electron.launch({
  args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
  cwd: workspace,
  env,
  timeout: 60000,
});
let page;
const shot = async (name) => {
  await page.waitForTimeout(350);
  await page.screenshot({
    path: join(output, name + ".png"),
    scale: "css",
    animations: "disabled",
  });
};
try {
  page = await workbenchPage(app);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  const editor = () =>
    page.locator(".composer :is(textarea,.composer-rich-input):visible").last();
  await editor().waitFor({ state: "visible", timeout: 30000 });
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Test project",
  });
  const project = (await call("projects", "list")).items.find(
    (item) => item.path === workspace,
  );
  assert.ok(project);
  const conversation = await call("workflowWrite", "create", {
    args: [project.id],
  });
  const title = "Private view fixture";
  await call("workflowWrite", "update", { args: [conversation.id, { title }] });
  const activate = async (locale) => {
    await page.evaluate(
      (language) => localStorage.setItem("yomni.locale", language),
      locale,
    );
    await page.reload();
    await page
      .locator(
        '.app-sidebar [data-sidebar-session="' + conversation.id + '"]:visible',
      )
      .last()
      .click();
    await expect(editor()).toBeEditable();
  };

  // Block capture at both boundaries. A passive retry must only reload the view.
  await page.addInitScript(() => {
    window.captureAttempts = 0;
    if (navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = () => {
        window.captureAttempts++;
        throw Error("Microphone disabled in this test");
      };
  });
  await app.evaluate(({ ipcMain, session }) => {
    const probe = (globalThis.voiceTest = {
      media: 0,
      install: 0,
      reads: 0,
      stage: "down",
    });
    session.defaultSession.setPermissionRequestHandler((_, kind, answer) => {
      if (kind === "media") probe.media++;
      answer(false);
    });
    for (const id of [
      "plugins:ui-request",
      "yomni.ui.command.execute",
      "yomni.command.execute",
    ]) {
      const original = ipcMain._invokeHandlers.get(id);
      if (!original) throw Error("Missing test IPC handler " + id);
      ipcMain.removeHandler(id);
      ipcMain.handle(id, async (event, req, ...args) => {
        if (
          req?.id?.startsWith("yomni.voice-input.install") ||
          (id === "yomni.ui.command.execute" &&
            req?.request?.id === "yomni.voice-input.microphone")
        ) {
          probe.install++;
          throw Error("Blocked voice install");
        }
        if (
          id !== "plugins:ui-request" ||
          req?.id !== "yomni.voice-input.microphone"
        )
          return original(event, req, ...args);
        probe.reads++;
        if (probe.stage === "down")
          throw Error("RemoteHostError PRIVATE_TEST_VOICE");
        const view = await original(event, req);
        if (probe.stage === "provider" && view?.value?.audioInput)
          view.value.audioInput = {
            ready: false,
            error: "Local voice model unavailable",
          };
        return view;
      });
    }
  });
  const state = () => app.evaluate(() => globalThis.voiceTest);
  const stage = (value) =>
    app.evaluate((_, value) => {
      globalThis.voiceTest.stage = value;
    }, value);
  const checkIdle = async () => {
    const probe = await state();
    assert.equal(
      probe.install +
        probe.media +
        (await page.evaluate(() => window.captureAttempts)),
      0,
    );
  };
  for (const [locale, theme, label, width] of [
    ["en", "light", "Reload voice input", 1330],
    ["zh-CN", "dark", "重新加载语音输入", 908],
  ]) {
    await stage("down");
    await call("appearance", "setMode", { mode: theme });
    await activate(locale);
    await resizeNativeWorkbench(app, page, width, theme === "dark" ? 660 : 810);
    const audio = page.locator(".plugin-audio-input:visible");
    const retry = audio.getByRole("button", { name: label, exact: true });
    await expect(retry).toBeEnabled();
    await retry.hover();
    await expect(
      page.getByRole("tooltip").filter({ hasText: label }),
    ).toBeVisible();
    await expect(page.locator("body")).not.toContainText(
      /RemoteHostError|PRIVATE_TEST_VOICE|plugins:ui-request|语音输入失败|Voice input failed/,
    );
    await shot("reload-" + theme);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    const before = (await state()).reads;
    await stage("ok");
    if (theme === "dark") await retry.press("Enter");
    else await retry.click();
    await expect(
      audio.getByRole("button", {
        name: /^(Prepare voice input|Voice input|准备语音输入|语音输入)$/,
      }),
    ).toBeEnabled();
    await expect(retry).toHaveCount(0);
    assert((await state()).reads > before);
    await checkIdle();
    await shot("restored-" + theme);
  }

  await stage("provider");
  await activate("zh-CN");
  await expect(
    page.getByText("Local voice model unavailable", { exact: true }),
  ).toBeVisible();
  await shot("provider-failure");
  await checkIdle();
  await stage("ok");
  await activate("en");
  const { zip, report } = await readDiagnosticArchive(app, page, output);
  const logs = report.timeline.filter(
    (e) => e.operation === "plugin.view.audio.read.ipc",
  );
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const content = await entry.async("string");
    for (const marker of [
      "PRIVATE_TEST_VOICE",
      title,
      ...[profile, workspace].flatMap((path) => [
        path,
        JSON.stringify(path).slice(1, -1),
        path.replaceAll("\\", "/"),
      ]),
      conversation.id,
      "Local voice model unavailable",
    ])
      assert(!content.includes(marker), "Private content in " + entry.name);
  }
  // A project-only empty draft can load too. Both reloads of the selected
  // conversation must agree on the same pseudonymous trace after page reload.
  const scoped = logs.filter((event) => event.trace);
  assert(scoped.length >= 2);
  assert.equal(new Set(scoped.map((event) => event.trace)).size, 1);
  assert.equal(new Set(scoped.map((event) => event.boot)).size, 1);
  for (const event of scoped) {
    assert.equal(event.source, "yomni.composer");
    assert.equal(event.level, "warn");
    assert.match(event.trace, /^[a-f0-9]{16}$/);
    assert.match(event.boot, /^[a-f0-9]{16}$/);
    assert(event.code);
  }
  assert.deepEqual(errors, []);
  const result = { passed: true, warnings: logs.length, ...(await state()) };
  await writeFile(join(output, "report.json"), JSON.stringify(result));
  console.log(JSON.stringify(result));
} catch (error) {
  if (page) await shot("failed").catch(() => {});
  throw error;
} finally {
  await app.close();
}
