import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const root = await mkdtemp(join(tmpdir(), "df-attachments-e2e-"));
const artifact = resolve("artifacts/conversation-install-20260914");
await mkdir(artifact, { recursive: true });
const fixture = await readFile(
  resolve("core/tests/fixtures/skill-packages.ts"),
  "utf8",
);
const zip = fixture.match(/skillZip =\s*"([^"]+)"/)[1];
let requests = 0;
const evidence = [];
const server = createServer(async (req, res) => {
  if (!req.url.includes("chat/completions")) {
    res
      .writeHead(200, { "content-type": "application/json" })
      .end('{"data":[{"id":"fixture-model"}]}');
    return;
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  const input = JSON.parse(body);
  requests++;
  const results = input.messages.filter((m) => m.role === "tool");
  let delta;
  const call = (name, args) => ({
    tool_calls: [
      {
        index: 0,
        id: `call-${requests}`,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  });
  if (requests === 1) {
    const user = input.messages.find((m) => m.role === "user");
    const metadata = JSON.parse(
      user.content.slice(user.content.lastIndexOf("\n") + 1),
    );
    assert.equal(metadata[0].name, "demo.zip");
    delta = call("extensions_manage", {
      action: "resolve",
      kind: "skill",
      attachmentId: metadata[0].id,
    });
  } else if (requests === 2) {
    const result = JSON.parse(results.at(-1).content);
    assert.equal(result.kind, "skill");
    delta = call("extensions_manage", {
      action: "install",
      planId: result.plans[0].id,
    });
  } else if (requests === 3) {
    const result = JSON.parse(results.at(-1).content);
    assert.equal(result.status, "installed");
    assert(input.tools.some((tool) => tool.function.name === "skills_execute"));
    delta = call("skills_execute", { action: "read", skillId: result.skillId });
  } else if (requests === 4) {
    const result = JSON.parse(results.at(-1).content);
    assert(result.rootPath);
    delta = call("skill_resource_read", {
      skillId: result.skillId,
      path: "references/guide.txt",
    });
  } else {
    assert(
      JSON.parse(results.at(-1).content).content.includes(
        "bundle reference evidence",
      ),
    );
    delta = { content: "已安装并读取技能参考资料，继续任务成功。" };
  }
  evidence.push({
    request: requests,
    tools: input.tools.map((t) => t.function.name),
    delta,
  });
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let application;
try {
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: root,
      ELECTRON_RENDERER_URL: "",
    },
  });
  let page = await application.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(page.locator(".composer textarea")).toBeVisible();
  await page.evaluate(async (baseUrl) => {
    await window.modera.models.saveProfile({
      name: "Fixture",
      protocol: "openai-chat",
      baseUrl,
      apiKey: "fixture-only",
      defaultModel: "fixture-model",
      models: ["fixture-model"],
    });
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible();
  const picked = join(root, "picked.txt");
  await writeFile(picked, "selected attachment", "utf8");
  await application.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, picked);
  await page
    .getByRole("button", { name: "\u6dfb\u52a0\u9644\u4ef6", exact: true })
    .click();
  await expect(page.locator(".composer .mu-chat-attachment")).toContainText(
    "picked.txt",
  );
  await page.locator(".composer .mu-chat-attachment button").click();
  await expect(page.locator(".composer .mu-chat-attachment")).toHaveCount(0);
  await page.locator(".composer").evaluate((element, base64) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(
      new File(
        [Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))],
        "demo.zip",
        { type: "application/zip" },
      ),
    );
    element.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }),
    );
  }, zip);
  await expect(page.locator(".composer .mu-chat-attachment")).toContainText(
    "demo.zip",
  );
  await page.screenshot({ path: join(artifact, "attachment-ready.png") });
  await page
    .locator(".composer textarea")
    .fill("安装这个技能并读取参考资料，然后继续任务");
  await page.locator(".composer textarea").press("Enter");
  // Approve only pending operations in this isolated fixture application.
  for (let attempt = 0; attempt < 150; attempt++) {
    await page.evaluate(async () => {
      for (const item of await window.modera.approvals.list())
        await window.modera.approvals.resolve(item.id, true);
    });
    if (
      await page
        .getByText("已安装并读取技能参考资料，继续任务成功。", { exact: true })
        .count()
    )
      break;
    await page.waitForTimeout(200);
  }
  await expect(
    page
      .getByText("已安装并读取技能参考资料，继续任务成功。", { exact: true })
      .last(),
  ).toBeVisible();
  assert.equal(requests, 5);
  assert.deepEqual(errors, []);
  await expect(
    page.locator(".message-row.user .mu-chat-attachment"),
  ).toContainText("demo.zip");
  await page.screenshot({ path: join(artifact, "installed-and-used.png") });
  const saved = await page.evaluate(async () => {
    const projects = await window.modera.projects.list();
    const conversations = await window.modera.conversations
      .list(projects.activeId)
      .then((result) => result.value);
    return window.modera.conversations
      .get(conversations[0].id)
      .then((result) => result.value);
  });
  assert.equal(saved.messages[0].attachments[0].name, "demo.zip");
  await application.close();
  application = undefined;
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: root,
      ELECTRON_RENDERER_URL: "",
    },
  });
  page = await application.firstWindow();
  await expect(page.locator(".composer textarea")).toBeVisible();
  const restored = await page.evaluate(async () => {
    const projects = await window.modera.projects.list();
    const plugins = await window.modera.plugins.list(projects.activeId);
    return plugins.plugins.filter((item) => item.manifest.kind === "skill");
  });
  assert.equal(restored[0].state, "active");
  await writeFile(
    join(artifact, "desktop-evidence.json"),
    JSON.stringify(
      {
        requests,
        errors,
        restored: restored.map((item) => ({
          name: item.manifest.name,
          state: item.state,
        })),
        evidence,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: real Electron drop → persisted attachment → resolve → install → same-run load → resource read → restart",
  );
} finally {
  await application?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
