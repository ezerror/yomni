import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
const evidence = join(
  desktop,
  "artifacts/desktop",
  "model-comparison-" + Date.now(),
);
const profile = join(evidence, "profile"),
  repo = join(evidence, "repo");
await mkdir(repo, { recursive: true });
await mkdir(profile);
const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
git(repo, "init", "-q");
git(
  repo,
  "-c",
  "user.name=Fixture",
  "-c",
  "user.email=test@example.invalid",
  "commit",
  "-qm",
  "Fixture",
  "--allow-empty",
);
const base = git(repo, "rev-parse", "HEAD");
const models = ["left-model", "right-model"];
const prompt = "Build a comparison fixture.";
const received = new Set();
let release;
const answer = new Promise((resolve) => {
  release = resolve;
});
const server = createServer(async (req, res) => {
  if (req.url === "/v1/models")
    return res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ data: models.map((id) => ({ id })) }));
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString());
  if (
    input.messages.some(
      (m) => m.role === "user" && JSON.stringify(m.content).includes(prompt),
    )
  ) {
    received.add(input.model);
    await answer;
  }
  const content = "Result from " + input.model + ".";
  if (!input.stream)
    return res
      .writeHead(200, { "content-type": "application/json" })
      .end(
        JSON.stringify({
          id: "qa",
          model: input.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content },
              finish_reason: "stop",
            },
          ],
        }),
      );
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const choice of [
    { delta: { role: "assistant", content }, finish_reason: null },
    { delta: {}, finish_reason: "stop" },
  ])
    res.write(
      "data: " +
        JSON.stringify({
          id: "qa",
          model: input.model,
          object: "chat.completion.chunk",
          choices: [{ index: 0, ...choice }],
        }) +
        "\n\n",
    );
  res.end("data: [DONE]\n\n");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const config = join(evidence, "config.yml");
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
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
for (const k of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[k];
let app,
  page,
  logs = "";
const panel = async (source) =>
  app.evaluate(
    async ({ webContents }, { source }) => {
      const content = webContents
        .getAllWebContents()
        .find((w) => w.getURL().includes("comparison.html"));
      return content?.executeJavaScript(source, true);
    },
    { source },
  );
const snap = async (file) => {
  const image = await app.evaluate(async ({ webContents }) => {
    const panel = webContents
      .getAllWebContents()
      .find((w) => w.getURL().includes("comparison.html"));
    return (await panel.capturePage()).toPNG().toString("base64");
  });
  await writeFile(join(evidence, file), Buffer.from(image, "base64"));
};
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
try {
  app = await _electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
  });
  for (const s of [app.process().stdout, app.process().stderr])
    s?.on("data", (p) => {
      logs = (logs + p).slice(-180000);
    });
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
  await call("projectOperations", "importDirectory", {
    path: repo,
    displayName: "Compare fixture",
  });
  const project = (await call("projects", "list", {})).items.find(
    (p) => p.name === "Compare fixture",
  );
  await call("projectOperations", "select", { id: project.id });
  const model = await call("modelOperations", "save", {
    name: "Compare connection",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "fixture",
    defaultModel: models[0],
    models,
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: model.id,
      model: models[0],
      reasoningEffort: "none",
    },
  });
  const parent = await call("workflowWrite", "create", { args: [project.id] });
  await call("workflowWrite", "appendMessage", {
    args: [
      parent.id,
      {
        id: randomUUID(),
        role: "user",
        content: "Compare results here",
        createdAt: new Date().toISOString(),
      },
      project.id,
    ],
  });
  await page.reload();
  await page
    .getByRole("button", { name: "Compare results here", exact: true })
    .first()
    .click();
  await page
    .locator(".yomni-capsule-button")
    .and(page.getByRole("button", { name: /^(项目操作|Project actions)$/ }))
    .last()
    .click();
  await page
    .getByRole("button", { name: /^(模型对比|Compare models)$/ })
    .click();
  await expect
    .poll(() => panel("document.body.innerText"), { timeout: 30000 })
    .toContain(models[1]);
  await panel(
    `const input=document.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,${JSON.stringify(prompt)});input.dispatchEvent(new Event("input",{bubbles:true}));for(const label of document.querySelectorAll("label"))if(label.textContent.includes("-model"))label.click();`,
  );
  await expect
    .poll(() =>
      panel('!document.querySelector("button[type=submit]").disabled'),
    )
    .toBe(true);
  await panel(
    "new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))",
  );
  await snap("models-light.png");
  await panel('document.querySelector("button[type=submit]").click()');
  await expect
    .poll(() => [...received].sort(), { timeout: 60000 })
    .toEqual(models);
  const children = (
    await call("workflowQuery", "list", { args: [project.id] })
  ).filter((s) => s.id !== parent.id);
  assert.equal(children.length, 2);
  const paths = new Set();
  for (const child of children) {
    const doc = await call("workflowQuery", "get", { args: [child.id] });
    const path = doc.workspaceBinding.path;
    paths.add(path);
    assert.equal(git(path, "rev-parse", "HEAD"), base);
    const name =
      doc.modelSelection?.model ??
      doc.messages.find((m) => m.modelSelection)?.modelSelection.model;
    assert.ok(
      models.includes(name),
      JSON.stringify({
        title: doc.title,
        model: doc.modelSelection,
        messageModel: doc.messages[0]?.modelSelection,
      }),
    );
    await writeFile(join(path, "index.html"), "<h1>" + name + "</h1>");
  }
  assert.equal(paths.size, 2);
  assert.equal(git(repo, "status", "--porcelain"), "");
  release();
  await expect
    .poll(() => panel("document.body.innerText"), { timeout: 45000 })
    .toContain("Result from right-model.");
  await expect
    .poll(() => panel("document.body.innerText"), { timeout: 45000 })
    .toContain("Result from left-model.");
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 800, 720);
  await expect
    .poll(() => panel("document.querySelector('article')?.innerText"), {
      timeout: 30000,
    })
    .toMatch(/差异|Diff/);
  await snap("results-dark.png");
  await resizeNativeWorkbench(app, page, 1260, 800);
  await panel(
    'Array.from(document.querySelectorAll("article:first-child button")).find(b=>/差异|Diff/.test(b.textContent)).click()',
  );
  await expect(page.locator(".review-app").first()).toContainText(
    "index.html",
    { timeout: 30000 },
  );
  await expect(page.locator(".review-app").first()).toContainText(
    "left-model",
    { timeout: 30000 },
  );
  await page.screenshot({ path: join(evidence, "left-diff.png") });
  const reopen = async () => {
    await page
      .getByRole("button", { name: "Compare results here", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("tab", { name: "Compare results here", exact: true }),
    ).toHaveAttribute("aria-selected", "true", { timeout: 30000 });
    const restored = page.getByRole("tab", {
      name: /^(模型对比|Compare models)$/,
    });
    if (await restored.count()) await restored.last().click();
    else {
      await page
        .locator(".yomni-capsule-button")
        .and(page.getByRole("button", { name: /^(项目操作|Project actions)$/ }))
        .last()
        .click();
      await page
        .getByRole("button", { name: /^(模型对比|Compare models)$/ })
        .click();
    }
    await expect
      .poll(() => panel("document.querySelector('article')?.innerText"), {
        timeout: 30000,
      })
      .toMatch(/差异|Diff/);
  };
  await reopen();
  await panel(
    'Array.from(document.querySelectorAll("article:last-child button")).find(b=>/预览|Preview/.test(b.textContent)).click()',
  );
  await expect(
    page.locator(".review-app iframe.review-preview").last(),
  ).toHaveAttribute("srcdoc", /<h1>right-model<\/h1>/, { timeout: 30000 });
  await page.screenshot({ path: join(evidence, "right-preview.png") });
  await reopen();
  await panel(
    'Array.from(document.querySelectorAll("article:last-child button")).find(b=>/会话|Conversation/.test(b.textContent)).click()',
  );
  await expect(
    page.getByText("Result from right-model.", { exact: true }).first(),
  ).toBeVisible({ timeout: 30000 });
  console.log("PASS", evidence);
} catch (error) {
  console.error(
    "Evidence",
    evidence,
    await panel("document.body.innerText").catch(() => ""),
    logs
      .split(/\r?\n/)
      .filter((l) =>
        /model comparison|activation issues|Error:|permission/i.test(l),
      )
      .slice(-30)
      .join("\n"),
  );
  await writeFile(join(evidence, "diagnostics.log"), logs);
  await page
    ?.screenshot({ path: join(evidence, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  release();
  await app?.close();
  server.closeAllConnections();
  server.close();
}
