import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, delimiter } from "node:path";
import { _electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(import.meta.dirname, "../..");
const driver = resolve(
  process.env.YOMNI_CUA_DRIVER ??
    join(
      desktop,
      "artifacts/computer-use/snapshot-driver/drivers/0.38.0-win32-" +
        process.arch,
      "cua-driver.exe",
    ),
);
await access(driver);
const evidence = join(
  desktop,
  "artifacts/desktop",
  "window-snapshot-" + Date.now(),
);
const profile = join(evidence, "profile"),
  repo = join(evidence, "repo");
await mkdir(profile, { recursive: true });
await mkdir(repo);
const executable = join(evidence, "YomniSnapshotFixture.exe"),
  ready = join(evidence, "ready.txt");
execFileSync(
  join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
  [
    "/nologo",
    "/target:winexe",
    "/r:System.Windows.Forms.dll",
    "/r:System.Drawing.dll",
    "/out:" + executable,
    resolve(desktop, "../../plugins/computer-use/tests/native-fixture.cs"),
  ],
  { windowsHide: true },
);
const config = join(evidence, "config.yml");
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8"))
    .replace(
      "yomni.computer-use: { enabled: false }",
      "yomni.computer-use: { enabled: true }",
    )
    .replace(
      "yomni.user-accounts: { enabled: true }",
      "yomni.user-accounts: { enabled: false }",
    ),
);
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
const pathKey =
  Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
env[pathKey] = dirname(driver) + delimiter + env[pathKey];
for (const k of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[k];
const fixture = spawn(executable, [ready, ready + ".hwnd"], {
  windowsHide: true,
  stdio: "ignore",
});
let app,
  page,
  logs = "";
const panel = (script) =>
  app.evaluate(async ({ webContents }, script) => {
    const view = webContents
      .getAllWebContents()
      .find((w) => w.getURL().includes("/snapshot.html"));
    return view?.executeJavaScript(script, true);
  }, script);
const capturePanel = async (name) => {
  const captured = await app.evaluate(async ({ webContents }) => {
    const surface = webContents
      .getAllWebContents()
      .find((w) => w.getURL().includes("/snapshot.html"));
    return (await surface.capturePage()).toPNG().toString("base64");
  });
  await writeFile(join(evidence, name), Buffer.from(captured, "base64"));
};
try {
  await expect
    .poll(() => readFile(ready, "utf8").catch(() => ""), { timeout: 15000 })
    .toBe(String(fixture.pid));
  app = await _electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => {
      logs = (logs + chunk).slice(-120000);
    });
  page = await workbenchPage(app);
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  await call("projectOperations", "importDirectory", {
    path: repo,
    displayName: "Snapshot fixture",
  });
  const project = (await call("projects", "list", {})).items.find(
    (p) => p.name === "Snapshot fixture",
  );
  await call("projectOperations", "select", { id: project.id });
  const session = await call("workflowWrite", "create", { args: [project.id] });
  const otherSession = await call("workflowWrite", "create", {
    args: [project.id],
  });
  await call("workflowWrite", "appendMessage", {
    args: [
      otherSession.id,
      {
        id: randomUUID(),
        role: "user",
        content: "Another snapshot chat",
        createdAt: new Date().toISOString(),
      },
      project.id,
    ],
  });
  await call("workflowWrite", "appendMessage", {
    args: [
      session.id,
      {
        id: randomUUID(),
        role: "user",
        content: "Window snapshot fixture",
        createdAt: new Date().toISOString(),
      },
      project.id,
    ],
  });
  await page.reload();
  await page
    .getByRole("button", { name: "Window snapshot fixture", exact: true })
    .first()
    .click();
  const editor = page.getByRole("textbox", { name: /^(消息|Message)$/ });
  const editorText = () =>
    editor.evaluate((el) => ("value" in el ? el.value : el.innerText));
  const savedDraft = (id) =>
    page.evaluate(
      (suffix) => {
        const key = Object.keys(localStorage).find((name) =>
          name.endsWith(suffix),
        );
        return key ? JSON.parse(localStorage.getItem(key)) : null;
      },
      "yomni.composer.draft.v1:" + encodeURIComponent(project.id) + ":" + id,
    );
  await editor.fill("/snapshot");
  await page
    .getByText("Window snapshot", { exact: true })
    .last()
    .click({ timeout: 20000 });
  await expect
    .poll(() => panel('document.querySelector("[role=combobox]")?.disabled'), {
      timeout: 30000,
    })
    .toBe(false);
  await panel(
    'document.querySelector("[role=combobox]").focus();document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}));',
  );
  const title = "Yomni Computer Use Test " + fixture.pid;
  await expect
    .poll(() =>
      panel(
        'Array.from(document.querySelectorAll("[role=option]")).some(o=>o.textContent===' +
          JSON.stringify(title) +
          ")",
      ),
    )
    .toBe(true);
  await panel(
    'const option=Array.from(document.querySelectorAll("[role=option]")).find(o=>o.textContent===' +
      JSON.stringify(title) +
      ');option.focus();option.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));',
  );
  await expect
    .poll(() => panel('document.querySelector("[role=combobox]").textContent'))
    .toContain(title);
  await editor.fill("Notes for the snapshot");
  const addToDraft = () =>
    panel(
      'Array.from(document.querySelectorAll("button")).find(b=>/添加到草稿|Add to draft/.test(b.textContent)).click()',
    );
  await addToDraft();
  const imageChip = page
    .locator(".attachment-chip-image:visible")
    .filter({ hasText: title + ".png" });
  await expect(imageChip).toBeVisible({ timeout: 30000 });
  await expect(editor).toHaveText("Notes for the snapshot");
  await imageChip.hover();
  await imageChip.locator(".attachment-remove").click();
  await expect(imageChip).toHaveCount(0);
  await panel('document.querySelector("[role=switch]").click()');
  await addToDraft();
  await expect
    .poll(() => panel('document.querySelector("[role=status]")?.innerText'), {
      timeout: 45000,
    })
    .toMatch(/窗口快照已添加|Snapshot added/);
  await expect(editor).toContainText("Notes for the snapshot");
  await expect(editor).toContainText("Test input");
  await expect(editor).toContainText("Waiting");
  await expect(imageChip).toBeVisible({ timeout: 15000 });
  await expect(
    imageChip.locator(".attachment-image-open"),
  ).toHaveAccessibleName(new RegExp(title));
  const doc = await call("workflowQuery", "get", { args: [session.id] });
  assert.equal(doc.messages.length, 1);
  await page.screenshot({ path: join(evidence, "draft-light.png") });
  await capturePanel("picker-light.png");
  const shortcutSwitch =
    'Array.from(document.querySelectorAll("[role=switch]")).find(button=>button.getAttribute("aria-label")?.includes("Ctrl+Shift+F9"))';
  await expect.poll(() => panel("!!" + shortcutSwitch)).toBe(true);
  await panel(shortcutSwitch + ".click()");
  const registered = () =>
    app.evaluate(({ globalShortcut }) =>
      globalShortcut.isRegistered("Control+Shift+F9"),
    );
  await expect.poll(registered, { timeout: 15000 }).toBe(true);
  await expect
    .poll(() => panel(shortcutSwitch + '.getAttribute("aria-checked")'))
    .toBe("true");
  await capturePanel("shortcut-enabled.png");
  await page
    .getByRole("button", { name: "Another snapshot chat", exact: true })
    .first()
    .click();
  await expect(page.getByRole("log")).toContainText("Another snapshot chat");
  await editor.fill("A different draft");
  await expect
    .poll(async () => (await savedDraft(otherSession.id))?.input)
    .toBe("A different draft");
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().startsWith("yomni-application:"),
    );
    window.focus();
  });
  execFileSync(
    executable,
    [
      "--snapshot-shortcut",
      String(fixture.pid),
      await readFile(ready + ".hwnd", "utf8"),
    ],
    { windowsHide: true, timeout: 8000 },
  );
  await expect
    .poll(async () => (await savedDraft(session.id))?.attachments.length, {
      timeout: 30000,
    })
    .toBe(2);
  await expect.poll(editorText).toBe("A different draft");
  assert.deepEqual((await savedDraft(otherSession.id)).attachments, []);
  await expect(imageChip).toHaveCount(0);
  await page
    .getByRole("button", { name: "Window snapshot fixture", exact: true })
    .first()
    .click();
  await expect(imageChip).toHaveCount(2, { timeout: 30000 });
  await expect.poll(editorText).toContain("Notes for the snapshot");
  await expect.poll(() => panel("!!" + shortcutSwitch)).toBe(true);
  await panel(shortcutSwitch + ".click()");
  await expect.poll(registered, { timeout: 15000 }).toBe(false);
  assert.equal(
    (await call("workflowQuery", "get", { args: [session.id] })).messages
      .length,
    1,
  );
  await page.screenshot({ path: join(evidence, "shortcut-draft.png") });
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 820, 720);
  await expect
    .poll(() => panel('!!document.querySelector("[data-theme=dark]")'))
    .toBe(true);
  await panel(
    "new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))",
  );
  await capturePanel("picker-dark.png");
  console.log("PASS", evidence);
} catch (error) {
  await writeFile(join(evidence, "diagnostics.log"), logs);
  console.error(
    "Evidence",
    evidence,
    logs
      .split(/\r?\n/)
      .filter((l) => /error:|Error:|activation issues/i.test(l))
      .slice(-12),
  );
  if (page)
    await page
      .screenshot({ path: join(evidence, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await app?.close();
  fixture.kill();
}
