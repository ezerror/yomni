import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { _electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(import.meta.dirname, "../..");
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `project-script-setup-${Date.now()}`,
);
const repository = join(artifacts, "repo"),
  checkout = join(artifacts, "worktree"),
  profile = join(artifacts, "profile");
await mkdir(join(repository, ".yomni"), { recursive: true });
await mkdir(profile);
const marker = join(checkout, "setup.txt");
const command =
  process.platform === "win32"
    ? "Set-Content setup.txt ready"
    : "printf ready > setup.txt";
await writeFile(
  join(repository, ".yomni/actions.json"),
  JSON.stringify({
    scripts: [{ name: "Prepare checkout", command, runOnWorktreeCreate: true }],
  }),
);
const git = (...args) =>
  execFileSync("git", ["-C", repository, ...args], { windowsHide: true });
git("init", "-q");
git("config", "user.email", "fixture@example.invalid");
git("config", "user.name", "Fixture");
git("add", ".");
git("commit", "-qm", "Fixture");
git("worktree", "add", "--detach", checkout, "HEAD");
const responseText = async () =>
  (await readFile(marker, "utf8").catch(() => "")).trim() === "ready"
    ? "Verified checkout setup."
    : "Initial checkout open.";
const server = createServer(async (request, response) => {
  if (request.url === "/v1/models")
    return response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ data: [{ id: "qa" }] }));
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString());
  const content = await responseText();
  if (input.stream) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const choice of [
      { delta: { role: "assistant", content }, finish_reason: null },
      { delta: {}, finish_reason: "stop" },
    ])
      response.write(
        "data: " +
          JSON.stringify({
            id: "fixture",
            model: "qa",
            object: "chat.completion.chunk",
            choices: [{ index: 0, ...choice }],
          }) +
          "\n\n",
      );
    return response.end("data: [DONE]\n\n");
  }
  response
    .writeHead(200, { "content-type": "application/json" })
    .end(
      JSON.stringify({
        id: "fixture",
        model: "qa",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
      }),
    );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const configFile = join(artifacts, "config.yml");
await writeFile(
  configFile,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const env = {
  ...process.env,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  ELECTRON_RENDERER_URL: "",
};
for (const name of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[name];
let app, page;
try {
  app = await _electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  await call("projectOperations", "importDirectory", {
    path: checkout,
    displayName: "Setup fixture",
  });
  const project = (await call("projects", "list", {})).items.find(
    (item) => item.name === "Setup fixture",
  );
  await call("projectOperations", "select", { id: project.id });
  const model = await call("modelOperations", "save", {
    name: "Setup fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "fixture",
    defaultModel: "qa",
    models: ["qa"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: { profileId: model.id, model: "qa", reasoningEffort: "none" },
  });
  await page.reload();
  const composer = page.locator(".composer textarea:visible").first();
  await composer.fill("Open the checkout.");
  await composer.press("Enter");
  await expect(
    page.getByText("Initial checkout open.", { exact: true }).last(),
  ).toBeVisible({ timeout: 60000 });
  const entry = page
    .getByRole("button", { name: /^(Project actions|项目操作)$/i })
    .and(page.locator("button[aria-expanded]")).last();
  await entry.click();
  const select = page.getByRole("button", { name: "选择项目脚本" });
  await select.click();
  await page
    .getByRole("button", {
      name: /工作树初始化 · Prepare checkout|Worktree setup · Prepare checkout/i,
    })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(command, { exact: true })).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "setup-light.png"),
    animations: "disabled",
  });
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 780, 720);
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await page.screenshot({
    path: join(artifacts, "setup-dark-narrow.png"),
    animations: "disabled",
  });
  await dialog
    .getByRole("button", { name: /在工作树中启用|Enable for worktrees/i })
    .click();
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Escape");
  await composer.fill("Verify setup before responding.");
  await composer.press("Enter");
  const reply = page.getByText("Verified checkout setup.", { exact: true }).last();
  await expect(reply).toBeAttached({ timeout: 60000 });
  if (!(await reply.isVisible())) {
    await page.getByRole("button", { name: /切换侧栏|Toggle side panel/i, pressed: true }).click();
  }
  await expect(reply).toBeVisible();
  assert.equal((await readFile(marker, "utf8")).trim(), "ready");
  console.log("PASS project setup", artifacts);
} catch (error) {
  if (page) {
    console.error(
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(-2000),
    );
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  }
  console.error("Evidence", artifacts);
  throw error;
} finally {
  await app?.close();
  server.closeAllConnections();
  server.close();
}
