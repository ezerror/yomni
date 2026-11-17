import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

export async function startDesktop({
  knowledgeArchive,
  enableKnowledge = true,
  embeddingHandler,
} = {}) {
  const root = resolve(import.meta.dirname, ".."),
    host = resolve(
      (process.env.YOMNI_HOST_WORKSPACE) || resolve(root, "../.."),
      "apps/desktop",
    );
  const hostRequire = createRequire(join(host, "package.json"));
  const data = await mkdtemp(join(tmpdir(), "yomni-knowledge-filesystem-"));
  const { prepareBundledPlugins } = await import(
    pathToFileURL(resolve(host, "../../tools/bundled-plugins.mjs")).href
  );
  const bundled = await prepareBundledPlugins([
    "yomni.default-agent",
    "yomni.knowledge",
  ]);
  for (const directory of ["default-agent", "knowledge"])
    await cp(join(bundled, directory), join(data, "plugins", directory), {
      recursive: true,
      dereference: true,
    });
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (request.url?.endsWith("/chat/completions")) {
      const complete = value.messages.some(
        (message) => message.role === "tool",
      );
      const delta = complete
        ? { content: "资料已找到。" }
        : {
            tool_calls: [
              {
                index: 0,
                id: "knowledge-test",
                type: "function",
                function: {
                  name: "knowledge_search",
                  arguments: JSON.stringify({ query: "风铃" }),
                },
              },
            ],
          };
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        "data: " +
          JSON.stringify({ choices: [{ delta }] }) +
          "\n\ndata: [DONE]\n\n",
      );
    } else {
      response.setHeader("content-type", "application/json");
      try {
        const vectors = embeddingHandler
          ? await embeddingHandler(value.input)
          : value.input.map(() => [1, 0]);
        response.end(
          JSON.stringify({
            data: vectors.map((embedding, index) => ({ index, embedding })),
          }),
        );
      } catch {
        response.statusCode = 503;
        response.end(
          JSON.stringify({
            error: { message: "Fixture embedding service unavailable" },
          }),
        );
      }
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { createTestRenderer } = await import(
    pathToFileURL(join(host, "tests/desktop/dev-renderer.mjs")).href
  );
  const previousCwd = process.cwd();
  process.chdir(host);
  const renderer = await createTestRenderer(data);
  process.chdir(previousCwd);
  await renderer.watcher.close();
  let app, page, embedding;
  const installArchive = async (file) => {
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [file],
      });
    }, file);
    const result = await page.evaluate(() =>
      window.yomni.plugins.market.importPackage(),
    );
    assert(result.ok, JSON.stringify(result));
    if (result.value?.token) {
      const installed = await page.evaluate(
        (token) => window.yomni.plugins.market.confirmInstall(token),
        result.value.token,
      );
      assert(installed.ok, JSON.stringify(installed));
    }
  };
  const setEnabled = async (enabled) => {
    const result = await page.evaluate(async (enabled) => {
      if (!enabled)
        return window.yomni.plugins.setEnabled("yomni.knowledge", false);
      const ticket = await window.yomni.plugins.prepareEnable(
        "yomni.knowledge",
        true,
      );
      return ticket.ok
        ? window.yomni.plugins.setEnabled(
            "yomni.knowledge",
            true,
            ticket.value.token,
          )
        : ticket;
    }, enabled);
    assert(result.ok, JSON.stringify(result));
  };
  try {
    app = await electron.launch({
      executablePath: hostRequire("electron"),
      cwd: host,
      args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
      env: {
        ...process.env,
        YOMNI_TEST_DATA: data,
        YOMNI_DATA_DIR: data,
        YOMNI_PLUGINS_DIR: join(data, "plugins"),
        YOMNI_TRUSTED_CORE_PLUGINS_DIR: join(data, "plugins"),
        ELECTRON_RENDERER_URL: renderer.resolvedUrls.local[0],
      },
    });
    page = await app.firstWindow();
    page.on("pageerror", (error) => console.error("HOST PAGE:", error));
    page.on("console", (message) => {
      if (message.type() === "error")
        console.error("HOST CONSOLE:", message.text());
    });
    await page.waitForFunction(() => !!window.yomni);
    if (
      (await page.evaluate(() => window.yomni.userAccounts.session()))
        .setupRequired
    )
      await page.evaluate(() =>
        window.yomni.userAccounts.setup({
          username: "knowledge-test",
          displayName: "Knowledge test",
          password: "isolated-filesystem-test-123",
        }),
      );
    await expect
      .poll(
        async () => {
          for (const window of app.windows())
            if (
              await window
                .locator(".workspace")
                .isVisible()
                .catch(() => false)
            ) {
              page = window;
              return true;
            }
          return false;
        },
        { timeout: 30000 },
      )
      .toBe(true);
    page.setDefaultTimeout(15000);
    if (!knowledgeArchive && enableKnowledge) {
      const snapshot = await page.evaluate(() =>
        window.yomni.plugins.list("default"),
      );
      const knowledge = snapshot.plugins.filter(
        (plugin) => plugin.manifest.id === "yomni.knowledge",
      );
      assert.equal(knowledge.length, 1);
      assert.equal(knowledge[0].origin, "bundled");
      assert.equal(knowledge[0].manifest.version, "0.14.0");
      assert.equal(
        knowledge[0].enabled,
        true,
        "Built-in knowledge is enabled by default",
      );
      assert.equal(
        knowledge[0].granted,
        true,
        "Locked built-in knowledge needs no external-package approval",
      );
    }
    if (knowledgeArchive) await installArchive(knowledgeArchive);
    const url = "http://127.0.0.1:" + server.address().port + "/v1";
    await page.evaluate(
      (baseUrl) =>
        window.yomni.models.saveProfile({
          name: "Fixture chat",
          protocol: "openai-chat",
          baseUrl,
          models: ["chat-test"],
          defaultModel: "chat-test",
        }),
      url,
    );
    embedding = await page.evaluate(
      (baseUrl) =>
        window.yomni.models.saveProfile({
          purpose: "embedding",
          name: "Fixture vectors",
          protocol: "openai-chat",
          baseUrl,
          models: ["embedding-test"],
          defaultModel: "embedding-test",
        }),
      url,
    );
    await app.evaluate(({ dialog }) => {
      globalThis.__originalDialog = dialog.showMessageBox;
      dialog.showMessageBox = async (options) =>
        options.message?.includes("Default Agent")
          ? { response: 1, checkboxChecked: false }
          : globalThis.__originalDialog(options);
    });
    for (const id of [
      ...(enableKnowledge && knowledgeArchive ? ["yomni.knowledge"] : []),
      "yomni.default-agent",
    ]) {
      const result = await page.evaluate(async (id) => {
        const ticket = await window.yomni.plugins.prepareEnable(id, true);
        if (!ticket.ok) return ticket;
        return window.yomni.plugins.setEnabled(id, true, ticket.value.token);
      }, id);
      assert(result.ok, JSON.stringify(result));
    }
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = globalThis.__originalDialog;
      delete globalThis.__originalDialog;
    });
    await page.reload();
    await expect(page.locator(".workspace")).toBeVisible();
  } catch (error) {
    await app?.close();
    await renderer?.close();
    server.closeAllConnections();
    server.close();
    throw error;
  }
  const open = async () => {
    await page
      .getByRole("navigation", { name: "工作台导航" })
      .getByRole("button", { name: "知识库", exact: true })
      .click();
    try {
      await expect(
        page.locator("[data-host-plugin-panel] .knowledge-workbench"),
      ).toBeVisible({ timeout: 30000 });
    } catch (error) {
      console.error(
        await page
          .locator(".plugin-frontend-error")
          .innerText()
          .catch(() => ""),
      );
      throw error;
    }
    assert.equal(
      await app.evaluate(
        ({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter((wc) => wc.getURL().startsWith("yomni-plugin-ui://")).length,
      ),
      0,
      "Knowledge must share the host renderer",
    );
  };
  const evaluate = async (source) => {
    return page.evaluate(`(async()=>{
      const realDocument = window.document;
      const root = Array.from(realDocument.querySelectorAll('[data-host-plugin-panel]')).find(e=>e.shadowRoot?.querySelector('.knowledge-workbench')).shadowRoot;
      const roots = [root, ...Array.from(realDocument.querySelectorAll('[data-host-panel-overlay]')).map(e=>e.shadowRoot)];
      const document = new Proxy(realDocument, {get(target,key){
        if(key==='querySelector') return selector=>roots.map(r=>r.querySelector(selector)).find(Boolean)??null;
        if(key==='querySelectorAll') return selector=>roots.flatMap(r=>Array.from(r.querySelectorAll(selector)));
        if(key==='body') return root.querySelector('.yomni-scope');
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      return await (${source});
    })()`);
  };
  const act = async (id, value) =>
    (
      await page.evaluate(
        ({ id, value }) =>
          window.yomni.plugins.uiRequest({
            id: "yomni.knowledge.workbench",
            projectId: "default",
            sessionId: "",
            locale: "zh-CN",
            action: { id, ...(value === undefined ? {} : { value }) },
          }),
        {
          id,
          value:
            typeof value === "string" || value === undefined
              ? value
              : JSON.stringify(value),
        },
      )
    ).data;
  const state = async () =>
    (
      await page.evaluate(() =>
        window.yomni.plugins.uiRequest({
          id: "yomni.knowledge.workbench",
          projectId: "default",
          sessionId: "",
          locale: "zh-CN",
        }),
      )
    ).data;
  const openTree = async (name) => {
    const find =
      "Array.from(document.querySelectorAll('[role=treeitem]')).find(e=>e.textContent.includes(" +
      JSON.stringify(name) +
      "))";
    await expect
      .poll(() => evaluate("!!(" + find + ") && !(" + find + ").disabled"))
      .toBe(true);
    const id = await evaluate("(" + find + ").dataset.treeId");
    await evaluate("(" + find + ").click()");
    await expect
      .poll(async () => {
        const s = await state();
        return id.startsWith("library:")
          ? s.libraryId === id && !s.folderId
          : s.folderId === id;
      })
      .toBe(true);
  };
  const click = (label) =>
    evaluate(
      "Array.from(document.querySelectorAll('button')).find(e => e.getAttribute('aria-label') === " +
        JSON.stringify(label) +
        " || e.textContent.trim() === " +
        JSON.stringify(label) +
        ").click()",
    );
  const artifacts = join(root, "artifacts/cue236");
  await mkdir(artifacts, { recursive: true });
  const capture = async (name) => {
    await page.waitForTimeout(350);
    await page.screenshot({
      path: join(artifacts, "desktop-host-" + name + ".png"),
    });
  };
  const setTheme = async (mode) => {
    await page.evaluate(async (mode) => {
      const t = await import("/src/app/theme.ts");
      t.saveThemePreferences({ ...t.readThemePreferences(), mode });
    }, mode);
    await expect
      .poll(() =>
        evaluate("document.querySelector('.yomni-scope')?.dataset.theme"),
      )
      .toBe(mode);
  };
  return {
    app,
    page,
    data,
    embedding,
    open,
    evaluate,
    act,
    state,
    click,
    openTree,
    capture,
    setTheme,
    artifacts,
    installArchive,
    setEnabled,
    close: async () => {
      await app.close();
      await renderer.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      if (
        dirname(resolve(data)) !== resolve(tmpdir()) ||
        !basename(data).startsWith("yomni-knowledge-filesystem-")
      )
        throw Error("Unexpected test data path");
      await rm(data, { recursive: true, force: true });
    },
  };
}
