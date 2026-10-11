import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, access } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const ordinary = process.env.MODERA_REVIEW_PLAIN === "1";
const data = await mkdtemp(join(tmpdir(), "modera-review-"));
const workspace = join(data, "workspace"),
  artifacts = resolve(
    ordinary
      ? "artifacts/desktop/change-review-plain"
      : "artifacts/desktop/git-review",
  );
await mkdir(workspace);
await mkdir(artifacts, { recursive: true });
const git = (...args) => execFileSync("git", args, { cwd: workspace });
if (!ordinary) {
  git("init");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
}
await writeFile(
  join(workspace, "example.ts"),
  Array.from({ length: 30 }, (_, i) => `export const value${i} = ${i};`).join(
    "\n",
  ) + "\n",
);
await writeFile(join(workspace, "prior.txt"), "original\n");
if (!ordinary) {
  git("add", ".");
  git("commit", "-m", "baseline");
}
await writeFile(join(workspace, "prior.txt"), "prior user edit\n");
const server = createServer(async (request, response) => {
  for await (const _ of request) {
    /* Drain request; model execution is simulated. */
  }
  await writeFile(
    join(workspace, "example.ts"),
    Array.from(
      { length: 30 },
      (_, i) => `export const value${i} = ${i === 15 ? 99 : i};`,
    ).join("\n") + "\n",
  );
  await writeFile(join(workspace, "new.md"), "# New file\n");
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: "已完成文件修改。" } }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let app;
try {
  app = await electron.launch({
    timeout: 20000,
    args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera);
  await app.evaluate(({ dialog }, workspace) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [workspace],
    });
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  }, workspace);
  await page.evaluate(() => window.modera.projects.importDirectory());
  const project = await page.evaluate(() => window.modera.projects.list());
  for (const id of [
    "modera.default-agent",
    "modera.git",
    "modera.file-manager",
  ]) {
    await page.evaluate(
      async ({ id, projectId }) => {
        const ticket = await window.modera.plugins.prepareEnable(
          id,
          projectId,
          true,
        );
        if (!ticket.ok) throw Error(JSON.stringify(ticket));
        const result = await window.modera.plugins.setEnabled(
          id,
          projectId,
          true,
          ticket.value.token,
        );
        if (!result.ok) throw Error(JSON.stringify(result));
      },
      { id, projectId: project.activeId },
    );
  }
  await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Review fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "fixture",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("修改文件");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const summary = page.locator(".turn-changes");
  await expect(summary).toContainText("已变更 2 个文件", { timeout: 30000 });
  await expect(summary).not.toContainText("prior.txt");
  await summary.getByRole("button", { name: /example.ts/ }).click();
  await expect
    .poll(
      async () =>
        (
          await app.evaluate(({ webContents }) =>
            webContents.getAllWebContents().map((w) => w.getURL()),
          )
        ).some((url) => url.startsWith("df-plugin-ui://")),
      { timeout: 15000 },
    )
    .toBe(true);
  const guests = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((w) => ({ id: w.id, url: w.getURL() })),
  );
  const guest = guests.find((w) => w.url.startsWith("df-plugin-ui://"));
  assert.ok(guest);
  const evaluateGuest = (script) =>
    app.evaluate(
      ({ webContents }, { id, script }) =>
        webContents.fromId(id).executeJavaScript(script),
      { id: guest.id, script },
    );
  await expect
    .poll(() => evaluateGuest("document.body.innerText"))
    .toContain("value15 = 99");
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "左右对照").focus()',
  );
  await expect
    .poll(() =>
      evaluateGuest('document.querySelector(".mu-tooltip")?.textContent ?? ""'),
    )
    .toContain("左右对照");
  assert.equal(
    await evaluateGuest(
      '(()=>{const s=getComputedStyle(document.querySelector(".mu-tooltip"));const sum=c=>(c.match(/\\d+/g)??[]).slice(0,3).reduce((a,b)=>a+Number(b),0);return sum(s.backgroundColor)<sum(s.color);})()',
    ),
    true,
  );
  await evaluateGuest("document.activeElement.blur()");
  await evaluateGuest(
    'document.querySelector(".review-tools .review-menu").open = true; document.querySelector(".review-main").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))',
  );
  assert.equal(
    await evaluateGuest(
      'document.querySelector(".review-tools .review-menu").open',
    ),
    false,
  );
  if (!ordinary) {
    await evaluateGuest(
      'document.querySelector(".review-heading .review-menu").open = true; document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))',
    );
    assert.equal(
      await evaluateGuest(
        'document.querySelector(".review-heading .review-menu").open',
      ),
      false,
    );
  }
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "左右对照").click()',
  );
  await expect
    .poll(() =>
      evaluateGuest(
        'document.querySelectorAll(".cm-mergeView .cm-editor").length',
      ),
    )
    .toBe(4);
  assert.equal(
    await evaluateGuest(
      'Array.from(document.querySelectorAll(".cm-changedText")).every(e => getComputedStyle(e).backgroundImage === "none" && getComputedStyle(e).textDecorationLine === "none")',
    ),
    true,
  );
  if (!ordinary) {
    const savedClipboard = await app.evaluate(({ clipboard }) =>
      clipboard.readText(),
    );
    try {
      await evaluateGuest(
        'Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("复制 git apply 命令")).click()',
      );
      await expect
        .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
        .toContain("git apply <<");
      assert.ok(
        (await app.evaluate(({ clipboard }) => clipboard.readText())).includes(
          "a/example.ts",
        ),
      );
    } finally {
      await app.evaluate(
        ({ clipboard }, text) => clipboard.writeText(text),
        savedClipboard,
      );
    }
  }
  assert.equal(
    await evaluateGuest(
      'document.querySelectorAll("[data-file=\\"new.md\\"] .cm-changedText").length',
    ),
    0,
  );
  assert.equal(
    await evaluateGuest(
      'document.querySelectorAll(".review-check").length >= 2',
    ),
    true,
  );
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "收起全部差异").click()',
  );
  await expect
    .poll(() =>
      evaluateGuest('document.querySelectorAll(".review-diff").length'),
    )
    .toBe(0);
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "展开全部差异").click()',
  );
  await expect
    .poll(() =>
      evaluateGuest('document.querySelectorAll(".review-diff").length'),
    )
    .toBe(2);
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "切换为单列差异").click()',
  );
  await expect
    .poll(() =>
      evaluateGuest('document.querySelectorAll(".cm-mergeView").length'),
    )
    .toBe(0);
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "左右对照").click()',
  );
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "文件导航").click()',
  );
  await expect
    .poll(() =>
      evaluateGuest('document.querySelector(".review-files")?.innerText ?? ""'),
    )
    .toContain("new.md");
  await evaluateGuest(
    'Array.from(document.querySelectorAll(".mu-file-nav-row")).find(b => b.textContent.includes("new.md")).click()',
  );
  await expect
    .poll(() =>
      evaluateGuest(
        'document.querySelector("[data-file=\\"new.md\\"] .review-diff")?.innerText ?? ""',
      ),
    )
    .toContain("New file");
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("渲染预览")).click()',
  );
  await expect
    .poll(() =>
      evaluateGuest(
        'document.querySelector("[data-file=\\"new.md\\"] .review-markdown h1")?.textContent ?? ""',
      ),
    )
    .toBe("New file");
  assert.equal(
    await evaluateGuest(
      'document.querySelectorAll("[data-file=\\"new.md\\"] .review-markdown").length',
    ),
    2,
  );
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("渲染预览")).click()',
  );
  await evaluateGuest(
    'Array.from(document.querySelectorAll(".mu-file-nav-row")).find(b => b.textContent.includes("example.ts")).click()',
  );
  await expect
    .poll(() =>
      evaluateGuest('document.querySelector(".review-diff")?.innerText ?? ""'),
    )
    .toContain("value15 = 99");
  const lightPng = await app.evaluate(
    async ({ webContents }, id) =>
      (await webContents.fromId(id).capturePage()).toPNG().toString("base64"),
    guest.id,
  );
  await writeFile(
    join(artifacts, "diff-light.png"),
    Buffer.from(lightPng, "base64"),
  );
  await writeFile(join(workspace, "example.ts"), "later edit\n");
  assert.ok(
    !(await evaluateGuest("document.body.innerText")).includes("later edit"),
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.getByRole("tab", { name: "深色", exact: true }).click();
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await expect(page.locator(".settings-workspace")).toHaveCount(0);
  await expect
    .poll(() =>
      evaluateGuest('document.querySelector(".review-app")?.dataset.theme'),
    )
    .toBe("dark");
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "切换为单列差异").focus()',
  );
  await expect
    .poll(() => evaluateGuest('!!document.querySelector(".mu-tooltip")'))
    .toBe(true);
  await expect
    .poll(() =>
      evaluateGuest(
        '(()=>{const e=document.querySelector(".mu-tooltip");if(!e)return false;const s=getComputedStyle(e);const sum=c=>(c.match(/\\d+/g)??[]).slice(0,3).reduce((a,b)=>a+Number(b),0);return sum(s.backgroundColor)>sum(s.color);})()',
      ),
    )
    .toBe(true);
  await evaluateGuest("document.activeElement.blur()");
  const png = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].capturePage())
      .toPNG()
      .toString("base64"),
  );
  await writeFile(join(artifacts, "dark.png"), Buffer.from(png, "base64"));
  const guestPng = await app.evaluate(
    async ({ webContents }, id) =>
      (await webContents.fromId(id).capturePage()).toPNG().toString("base64"),
    guest.id,
  );
  await writeFile(
    join(artifacts, "diff-dark.png"),
    Buffer.from(guestPng, "base64"),
  );
  await evaluateGuest(
    'Array.from(document.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === "在文件浏览器中打开")?.click()',
  );
  await expect
    .poll(
      async () =>
        (
          await app.evaluate(({ webContents }) =>
            webContents.getAllWebContents().map((w) => w.getURL()),
          )
        ).filter((url) => url.startsWith("df-plugin-ui://")).length,
    )
    .toBeGreaterThan(1);
  console.log(
    "PASS: production summary, historical diff, theme update and file-manager navigation",
    artifacts,
  );
  if (ordinary)
    await assert.rejects(
      access(join(workspace, ".git")),
      "Ordinary review must never initialize Git",
    );
} catch (error) {
  if (app) {
    console.log(
      "Failure window",
      await (await app.firstWindow()).locator("body").innerText(),
    );
    console.log(
      "Contents",
      await app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .map((w) => ({ id: w.id, url: w.getURL() })),
      ),
    );
    await (
      await app.firstWindow()
    ).screenshot({ path: join(artifacts, "failure.png") });
  }
  throw error;
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
}
