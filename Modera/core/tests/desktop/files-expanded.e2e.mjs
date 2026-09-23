import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "df-expanded-ui-"));
const artifacts = resolve("artifacts/desktop/files-expanded");
await mkdir(artifacts, { recursive: true });
await writeFile(
  join(data, "plugins.json"),
  JSON.stringify({
    installed: [],
    global: { "modera.workspace": true, "modera.search": true },
    projects: {},
  }),
);
const steps = [
  ["workspace_create", { path: "a.txt", content: "before" }],
  ["workspace_create", { path: "b.txt", content: "before" }],
  [
    "workspace_batch_edit",
    {
      files: ["a.txt", "b.txt"].map((path) => ({
        path,
        edits: [{ searchContent: "before", replaceContent: "after" }],
      })),
    },
  ],
  ["grep_search", { pattern: "^after$", regex: true, glob: "*.txt" }],
  ["glob_files", { glob: "*.txt" }],
];
let requests = 0;
const results = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const messages = JSON.parse(body).messages;
  const last = messages.at(-1);
  if (last?.role === "tool") results.push(JSON.parse(last.content));
  const step = steps[requests++];
  const delta = step
    ? {
        tool_calls: [
          {
            index: 0,
            id: `files-${requests}`,
            type: "function",
            function: { name: step[0], arguments: JSON.stringify(step[1]) },
          },
        ],
      }
    : { content: "文件和搜索验证完成" };
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Test",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await page
    .getByPlaceholder("告诉 Modera 你想完成什么……")
    .fill("创建并批量编辑两个文件，然后搜索它们");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  for (let index = 0; index < steps.length; index++) {
    const allow = page.getByRole("button", { name: "允许本次", exact: true });
    await expect(allow).toBeVisible();
    if (index === 2) {
      await expect(page.locator(".tool-approval")).toContainText(
        "a.txt",
      );
      await expect(page.locator(".tool-approval")).toContainText(
        "b.txt",
      );
      await page.screenshot({ path: join(artifacts, "batch-approval.png") });
    }
    await allow.click();
    await expect.poll(() => requests).toBeGreaterThan(index + 1);
  }
  await expect(
    page.getByText("文件和搜索验证完成", { exact: true }),
  ).toBeVisible();
  assert.equal(results.length, 5);
  assert.equal(results[2].status, "applied");
  assert.equal(results[3].matches.length, 2);
  assert.deepEqual(results[4].files, ["a.txt", "b.txt"]);
  assert.deepEqual(errors, []);
  console.log(
    "Files desktop passed: batch diff approval, two-file mutation, bundled ripgrep and glob.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
