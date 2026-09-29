import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "df-browser-"));
const server = createServer(async (request, response) => {
  if (request.method === "POST") {
    for await (const _chunk of request) {
      /* Drain the mock model request. */
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta: { content: `[本地预览](http://127.0.0.1:${server.address().port}/first)` } }] })}\n\ndata: [DONE]\n\n`,
    );
  } else {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      `<title>${request.url === "/second" ? "Second" : "First"}</title><h1>Preview ${request.url}</h1><a href="/second" id="next">Next</a>`,
    );
  }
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
  await page.locator(".workspace").waitFor();
  await page.evaluate(async (baseUrl) => {
    await window.modera.models.saveProfile({
      name: "Test",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "test",
      models: ["test"],
      apiKey: "test-only",
    });
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.browser",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.browser",
      null,
      true,
      ticket.value.token,
    );
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("给我链接");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.getByRole("link", { name: "本地预览", exact: true }).click();
  const all = () =>
    app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().map((wc) => ({
        id: wc.id,
        url: wc.getURL(),
        pid: wc.getOSProcessId(),
      })),
    );
  await expect
    .poll(
      async () =>
        (await all()).filter((item) => item.url.endsWith("/first")).length,
    )
    .toBe(1);
  let contents = await all();
  const guest = contents.find((item) => item.url.startsWith("df-plugin-ui://"));
  const remote = contents.find((item) => item.url.endsWith("/first"));
  assert.ok(guest && remote);
  await expect
    .poll(() =>
      app.evaluate(
        ({ BrowserWindow }, id) =>
          BrowserWindow.getAllWindows()[0]
            .contentView.children.find((view) => view.webContents?.id === id)
            ?.getVisible(),
        remote.id,
      ),
    )
    .toBe(true);
  assert.notEqual(guest.pid, remote.pid);
  const run = (id, source) =>
    app.evaluate(
      ({ webContents }, args) =>
        webContents.fromId(args.id).executeJavaScript(args.source),
      { id, source },
    );
  assert.deepEqual(
    await run(
      remote.id,
      "[typeof require, typeof window.modera, typeof window.moderaPlugin]",
    ),
    ["undefined", "undefined", "undefined"],
  );
  await expect
    .poll(() => run(remote.id, "document.readyState"))
    .toBe("complete");
  await app.evaluate(
    ({ webContents }, id) =>
      webContents
        .fromId(id)
        .executeJavaScript("document.getElementById('next').click()", true),
    remote.id,
  );
  await expect.poll(() => run(remote.id, "document.title")).toBe("Second");
  await run(
    guest.id,
    "window.moderaPlugin.webPreview.command({type:'back'})",
  );
  await expect.poll(() => run(remote.id, "document.title")).toBe("First");
  await run(
    guest.id,
    "window.moderaPlugin.webPreview.command({type:'forward'})",
  );
  await expect.poll(() => run(remote.id, "document.title")).toBe("Second");
  assert.equal(
    await run(
      guest.id,
      "window.moderaPlugin.webPreview.command({type:'navigate',url:'file:///C:/Windows/win.ini'}).then(()=>false,()=>true)",
    ),
    true,
  );
  await run(remote.id, "window.open('https://example.com')");
  await expect
    .poll(() => run(guest.id, "document.getElementById('status').textContent"))
    .toContain("已阻止");
  await run(
    guest.id,
    "window.moderaPlugin.webPreview.layout({x:0,y:0,width:8000,height:8000,visible:true})",
  );
  const visible = await app.evaluate(
    ({ BrowserWindow }, id) =>
      BrowserWindow.getAllWindows()[0]
        .contentView.children.find((view) => view.webContents?.id === id)
        ?.getVisible(),
    remote.id,
  );
  assert.equal(visible, false, "Invalid geometry hides the remote view");
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("主体仍然可以输入");
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("modera.browser", null, false),
  );
  await expect
    .poll(async () =>
      (await all()).some(
        (item) => item.id === remote.id || item.id === guest.id,
      ),
    )
    .toBe(false);
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toHaveValue("主体仍然可以输入");
  console.log(
    "PASS: browser preview, native isolation, navigation, blocked scheme/popup, bounded geometry and disable cleanup",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
