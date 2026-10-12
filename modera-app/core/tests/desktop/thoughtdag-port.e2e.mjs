import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const base = await mkdtemp(join(tmpdir(), "modera-thoughtdag-"));
const data = join(base, "profile");
const project = join(base, "project");
const screenshot = resolve(
  "C:/Users/ezerr/.codex/visualizations/2026/10/09/01a12003-c1f9-7772-9b2e-8e652fdf6a86/thoughtdag-desktop.png",
);
const tutorialScreenshot = resolve(
  "C:/Users/ezerr/.codex/visualizations/2026/10/09/01a12003-c1f9-7772-9b2e-8e652fdf6a86/thoughtdag-tutorial-fixed.png",
);
await Promise.all([
  mkdir(data),
  mkdir(project),
  mkdir(resolve(screenshot, ".."), { recursive: true }),
]);
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "ThoughtDAG test",
        path: project,
        source: "builtin",
      },
    ],
  }),
);
const requests = [];
const watchdog = setTimeout(() => {
  console.error("ThoughtDAG desktop test timeout");
  application?.process().kill();
  process.exit(1);
}, 90000);
watchdog.unref();
const server = createServer(async (request, response) => {
  if (request.url === "/v1/chat/completions") {
    let body = "";
    for await (const part of request) body += part;
    requests.push(JSON.parse(body));
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write('data: {"choices":[{"delta":{"content":"Port test"}}]}\n\n');
    if (requests.length === 1)
      await new Promise((done) => setTimeout(done, 900));
    response.end(
      'data: {"choices":[{"delta":{"content":" answer"}}]}\n\ndata: [DONE]\n\n',
    );
    return;
  }
  response.writeHead(404);
  response.end();
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let application;
try {
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await application.firstWindow({ timeout: 30000 });
  await expect(page.locator(".workspace")).toBeVisible();
  await enableDefaultAgent(application, page);
  await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "ThoughtDAG fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  const enabled = await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.thoughtdag",
      null,
      true,
    );
    if (!ticket.ok) return ticket;
    return window.modera.plugins.setEnabled(
      "modera.thoughtdag",
      null,
      true,
      ticket.value.token,
    );
  });
  if (!enabled.ok) throw new Error("ThoughtDAG activation failed");
  await page
    .getByRole("button", { name: "ThoughtDAG test", exact: true })
    .click();
  const nav = page.getByRole("navigation", { name: "工作台导航" });
  await expect(
    nav.getByRole("button", { name: "思维画布", exact: true }),
  ).toBeVisible();
  await nav.getByRole("button", { name: "思维画布", exact: true }).click();
  await expect(
    page.locator(".workspace.native-conversation-view"),
  ).toBeVisible();
  await expect(page.locator(".workspace.canvas-only-workbench")).toBeVisible();
  await expect(
    page.locator(
      ".workspace.canvas-only-workbench > .topbar .mu-chat-topbar-actions",
    ),
  ).toBeHidden();
  const view = async (code) =>
    application.evaluate(async ({ BrowserWindow }, script) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const child of window.contentView.children) {
          if (
            !child.getVisible() ||
            !child.webContents?.getURL().startsWith("df-plugin-ui:")
          )
            continue;
          if (
            await child.webContents
              .executeJavaScript("!!document.querySelector('.react-flow')")
              .catch(() => false)
          )
            return child.webContents.executeJavaScript(script);
        }
      return null;
    }, code);
  await expect
    .poll(
      () =>
        view(
          "document.querySelector('.react-flow')?.getBoundingClientRect().width || 0",
        ),
      { timeout: 20000 },
    )
    .toBeGreaterThan(100);
  const media = await view(
    "(async()=>{const images=[];for(const name of ['prune-zh.gif','map-zh.gif','reading-zh.gif','ref-zh.gif','prune-en.gif','map-en.gif','reading-en.gif','ref-en.gif'])images.push(await new Promise(resolve=>{const img=new Image();img.onload=()=>resolve({name,ok:img.naturalWidth>0});img.onerror=()=>resolve({name,ok:false});img.src=new URL('./tutorial/'+name,location.href).href}));const video=await new Promise(resolve=>{const v=document.createElement('video');v.preload='metadata';v.onloadedmetadata=()=>resolve({ok:true,width:v.videoWidth});v.onerror=()=>resolve({ok:false,code:v.error?.code});v.src=new URL('./whats-new/zoom-ladder-zh.mp4',location.href).href;setTimeout(()=>resolve({ok:false,timeout:true}),5000)});return {images,video}})()",
  );
  if (media.images.some((item) => !item.ok) || !media.video.ok)
    throw new Error(
      `ThoughtDAG bundled media failed: ${JSON.stringify(media)}`,
    );
  await view(
    "if(!document.querySelector('button[aria-label=\"2/4\"]'))[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='如何使用')?.click()",
  );
  await expect
    .poll(
      () => view("!!document.querySelector('button[aria-label=\"2/4\"]')"),
      { timeout: 5000 },
    )
    .toBe(true);
  for (const pageNumber of ["2/4", "3/4"]) {
    await view(
      `document.querySelector('button[aria-label="${pageNumber}"]')?.click()`,
    );
    await expect
      .poll(
        () =>
          view(
            "(()=>{const imgs=[...document.querySelectorAll('img[src*=\"tutorial/\"]')];return imgs.length===2&&imgs.every(x=>x.complete&&x.naturalWidth>0)})()",
          ),
        { timeout: 5000 },
      )
      .toBe(true);
  }
  const tutorialImage = await application.evaluate(
    async ({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        for (const child of window.contentView.children) {
          if (
            child.getVisible() &&
            child.webContents?.getURL().startsWith("df-plugin-ui:")
          )
            return (await child.webContents.capturePage())
              .toPNG()
              .toString("base64");
        }
      throw new Error("No tutorial screenshot target");
    },
  );
  await writeFile(tutorialScreenshot, Buffer.from(tutorialImage, "base64"));
  await view(
    "[...document.querySelectorAll('.fixed button')].find(x=>x.querySelector('svg[data-icon=x]'))?.click()",
  );
  const baseline = await view(
    "({title: document.title, nodes: document.querySelectorAll('.react-flow__node').length, buttons: [...document.querySelectorAll('button')].slice(0,25).map(x => x.textContent?.trim()).filter(Boolean)})",
  );
  const model = await view("fetch('/api/models').then(r => r.json())");
  if (!(await view("!!document.querySelector('[data-modera-cwd]')")))
    throw new Error("Modera canvas working-directory control missing");
  if (
    !model.models.some(
      (item) =>
        item.name === "test" &&
        item.provider === "ThoughtDAG fixture" &&
        item.efforts?.includes("none"),
    )
  )
    throw new Error(`Native model catalog missing: ${JSON.stringify(model)}`);
  const stream = await view(
    `fetch('/api/stream',{method:'POST',body:JSON.stringify({model:${JSON.stringify(model.models[0].id)},messages:[{role:'user',content:'Port test question'}]})}).then(r=>r.text())`,
  );
  const context = JSON.stringify(requests.at(-1).messages);
  if ((await readdir(join(data, "thoughtdag-workspaces"))).length !== 1)
    throw new Error("Canvas workspace was not allocated for the native run");
  const chosenWorkspace = join(base, "chosen-workspace");
  await mkdir(chosenWorkspace);
  await application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, chosenWorkspace);
  await view("document.querySelector('[data-modera-cwd]')?.click()");
  await expect
    .poll(() => view("!!document.querySelector('[data-modera-cwd-pick]')"), {
      timeout: 5000,
    })
    .toBe(true);
  await view("document.querySelector('[data-modera-cwd-pick]')?.click()");
  await expect
    .poll(
      () =>
        view(
          "document.querySelector('[data-modera-cwd]')?.textContent?.includes('chosen-workspace')",
        ),
      { timeout: 5000 },
    )
    .toBe(true);
  const chosenStream = await view(
    `fetch('/api/stream',{method:'POST',body:JSON.stringify({model:${JSON.stringify(model.models[0].id)},messages:[{role:'user',content:'Chosen workspace test'}]})}).then(r=>r.text())`,
  );
  if (!chosenStream.includes("data: [DONE]"))
    throw new Error("Native run in selected workspace did not complete");
  await expect
    .poll(() => requests.length, { timeout: 20000 })
    .toBeGreaterThan(0);
  if (
    !context.includes("Port test question") ||
    !stream.includes('"text":"Port test"') ||
    !stream.includes('"text":" answer"') ||
    !stream.includes("data: [DONE]")
  )
    throw new Error(`Model streaming bridge failed: ${stream}`);
  const ladder = await view(
    "fetch('/api/claude',{method:'POST',body:JSON.stringify({messages:[{role:'user',content:'Below are the numbered sentences of an answer. Output only JSON.'}]})}).then(r=>r.json())",
  );
  if (!ladder.text?.includes("Port test answer"))
    throw new Error(
      `Canvas helper model bridge failed: ${JSON.stringify(ladder)}`,
    );
  await expect(page.locator(".native-detail-shell")).toBeHidden();
  await view(
    "(()=>{const e=document.querySelector('textarea');if(!e)throw Error('ThoughtDAG composer missing');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'UI port question');e.dispatchEvent(new Event('input',{bubbles:true}));return e.value})()",
  );
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='发送')?.disabled",
        ),
      { timeout: 5000 },
    )
    .toBe(false);
  await view(
    "[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='发送')?.click()",
  );
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('.react-flow__node')].some(x=>x.textContent?.includes('Port test answer'))",
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  const uiGeneratedNodes = await view(
    "document.querySelectorAll('.react-flow__node').length",
  );
  await view(
    "document.querySelector('.thought-node')?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))",
  );
  await expect
    .poll(
      () => view("!!document.querySelector('[data-focus-panel] textarea')"),
      { timeout: 5000 },
    )
    .toBe(true);
  await view(
    "(()=>{const e=document.querySelector('[data-focus-panel] textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Follow up through canvas');e.dispatchEvent(new Event('input',{bubbles:true}))})()",
  );
  const beforeFollowup = requests.length;
  await view(
    "[...document.querySelectorAll('[data-focus-panel] button')].find(x=>x.querySelector('svg[data-icon=send]'))?.click()",
  );
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('.react-flow__node')].some(x=>x.textContent?.includes('Follow up through canvas'))",
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  await expect
    .poll(() => requests.length, { timeout: 20000 })
    .toBeGreaterThan(beforeFollowup);
  await expect
    .poll(() => view("document.querySelectorAll('.react-flow__edge').length"), {
      timeout: 5000,
    })
    .toBeGreaterThan(0);
  const followupEdges = await view(
    "document.querySelectorAll('.react-flow__edge').length",
  );
  if (
    await view(
      "document.querySelector('[data-focus-panel]')?.textContent?.includes('::test')",
    )
  )
    throw new Error("Canvas displayed the internal Modera model identity");
  if (
    followupEdges < 1 ||
    !JSON.stringify(requests.at(-1).messages).includes("UI port question")
  )
    throw new Error("Follow-up context or edge missing");
  const sampleNodes = await view(
    "document.querySelectorAll('.react-flow__node').length",
  );
  await view(
    "[...document.querySelectorAll('button')].find(x=>x.textContent?.includes('My Canvas'))?.click()",
  );
  const menu = await view(
    "[...document.querySelectorAll('button')].map(x=>x.textContent?.trim()).filter(Boolean).filter(x=>x.includes('画布')||x.includes('Modera'))",
  );
  await view(
    "[...document.querySelectorAll('button')].find(x=>x.textContent?.includes('挂载 Modera 会话'))?.click()",
  );
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('li')].some(x=>x.textContent?.includes('Port test question'))",
        ),
      { timeout: 10000 },
    )
    .toBe(true);
  const mountList = await view(
    "[...document.querySelectorAll('li')].map(x=>x.textContent?.trim()).filter(x=>x.includes('Port test question'))",
  );
  await view(
    "[...document.querySelectorAll('li')].find(x=>x.textContent?.includes('Port test question'))?.querySelector('input[type=checkbox]')?.click()",
  );
  await view(
    "[...document.querySelectorAll('button')].find(x=>x.textContent?.includes('导入选中的 1 个'))?.click()",
  );
  await expect
    .poll(() => view("document.querySelectorAll('.react-flow__node').length"), {
      timeout: 10000,
    })
    .toBeGreaterThan(sampleNodes);
  const mountedNodes = await view(
    "document.querySelectorAll('.react-flow__node').length",
  );
  await view(
    "[...document.querySelectorAll('.fixed button')].filter(x=>x.querySelector('svg[data-icon=x]')).forEach(x=>x.click())",
  );
  await new Promise((done) => setTimeout(done, 600));
  await view(
    "document.querySelector('.react-flow__controls-fitview')?.click()",
  );
  await new Promise((done) => setTimeout(done, 1500));
  await view(
    "document.querySelector('.react-flow__controls-zoomout')?.click();document.querySelector('.react-flow__controls-zoomout')?.click()",
  );
  await new Promise((done) => setTimeout(done, 500));
  await view(
    "[...document.querySelectorAll('.fixed button')].filter(x=>x.querySelector('svg[data-icon=x]')).forEach(x=>x.click())",
  );
  await new Promise((done) => setTimeout(done, 600));
  const image = await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      for (const child of window.contentView.children) {
        if (
          child.getVisible() &&
          child.webContents?.getURL().startsWith("df-plugin-ui:")
        )
          return (await child.webContents.capturePage())
            .toPNG()
            .toString("base64");
      }
    throw new Error("No frontend screenshot target");
  });
  await writeFile(screenshot, Buffer.from(image, "base64"));
  await view(
    "[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='My Canvas')?.click()",
  );
  await view(
    "[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='新建画布')?.click()",
  );
  await expect
    .poll(() => view("document.querySelectorAll('.react-flow__node').length"), {
      timeout: 10000,
    })
    .toBe(0);
  const newCanvas = await view(
    "[...document.querySelectorAll('button')].map(x=>x.textContent?.trim()).find(x=>x==='Untitled')",
  );
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='Untitled')?.disabled",
        ),
      { timeout: 10000 },
    )
    .toBe(false);
  await view(
    "[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='Untitled')?.click()",
  );
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('div.group')].some(x=>x.textContent?.includes('My Canvas'))",
        ),
      { timeout: 5000 },
    )
    .toBe(true);
  await view(
    "[...document.querySelectorAll('div.group')].find(x=>x.textContent?.includes('My Canvas'))?.click()",
  );
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('.react-flow__node')].some(x=>x.textContent?.includes('UI port question'))",
        ),
      { timeout: 10000 },
    )
    .toBe(true);
  await view("location.reload()");
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('.react-flow__node')].some(x=>x.textContent?.includes('UI port question'))",
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  await view("window.moderaPlugin.setTheme('dark')");
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.theme), {
      timeout: 10000,
    })
    .toBe("dark");
  await expect
    .poll(() => view("document.documentElement.dataset.theme"), {
      timeout: 10000,
    })
    .toBe("dark");
  await view("location.reload()");
  await expect
    .poll(() => view("document.documentElement.dataset.theme"), {
      timeout: 10000,
    })
    .toBe("dark");
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('.react-flow__node')].some(x=>x.textContent?.includes('UI port question'))",
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  await nav.getByRole("button", { name: "主页", exact: true }).click();
  await nav.getByRole("button", { name: "思维画布", exact: true }).click();
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('.react-flow__node')].some(x=>x.textContent?.includes('UI port question'))",
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  await expect
    .poll(() => view("document.documentElement.dataset.theme"), {
      timeout: 10000,
    })
    .toBe("dark");
  await page.evaluate(async () => {
    const key = "modera.theme";
    const preferences = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(
      key,
      JSON.stringify({ ...preferences, mode: "light" }),
    );
    await window.modera.app.setTheme("light");
    window.dispatchEvent(new Event("modera:theme-change"));
  });
  await expect
    .poll(() => view("document.documentElement.dataset.theme"), {
      timeout: 10000,
    })
    .toBe("light");
  await view("window.moderaPlugin.setTheme('dark')");
  await expect
    .poll(() => view("document.documentElement.dataset.theme"), {
      timeout: 10000,
    })
    .toBe("dark");
  await application.close();
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  const reopened = await application.firstWindow({ timeout: 30000 });
  await expect(reopened.locator(".workspace")).toBeVisible();
  await reopened
    .getByRole("button", { name: "ThoughtDAG test", exact: true })
    .click();
  await reopened
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "思维画布", exact: true })
    .click();
  await expect
    .poll(
      () =>
        view(
          "[...document.querySelectorAll('.react-flow__node')].some(x=>x.textContent?.includes('UI port question'))",
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  await expect
    .poll(() => view("document.documentElement.dataset.theme"), {
      timeout: 10000,
    })
    .toBe("dark");
  if (!newCanvas) throw new Error("New independent canvas was not created");
  const hiddenSessions = await reopened.evaluate(async () => {
    const result = await window.modera.conversations.list("default");
    if (!result.ok) throw new Error(result.error.message);
    return result.value.map((item) => ({
      title: item.title,
      hidden: item.hidden,
    }));
  });
  if (
    !hiddenSessions.some(
      (item) =>
        item.hidden === true && item.title.includes("Port test question"),
    ) ||
    !hiddenSessions.some(
      (item) =>
        item.hidden === true &&
        item.title.startsWith("Below are the numbered sentences"),
    )
  )
    throw new Error(
      `Canvas conversations were not marked hidden: ${JSON.stringify(hiddenSessions)}`,
    );
  const unadaptedApi = await view(
    "(async()=>{const paths=['/api/pdf-extract','/api/fetch-url','/api/judge','/api/tools','/api/runtime-providers','/api/probe-models','/api/approvals/example'];return Promise.all(paths.map(async path=>{try{const r=await fetch(path,{method:'POST',body:'{}'});return {path,status:r.status}}catch(e){return {path,error:String(e)}}}))})()",
  );
  await reopened
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "主页", exact: true })
    .click();
  await expect(reopened.locator(".conversation-list")).not.toContainText(
    "Port test question",
  );
  await reopened.getByRole("button", { name: "查看隐藏会话" }).click();
  await expect(reopened.locator(".conversation-list")).toContainText(
    "Port test question",
  );
  console.log(
    JSON.stringify({
      baseline,
      media,
      model,
      modelCalls: requests.length,
      uiGeneratedNodes,
      followupEdges,
      sampleNodes,
      menu,
      mountList,
      mountedNodes,
      hiddenSessions,
      unadaptedApi,
      screenshot,
      tutorialScreenshot,
    }),
  );
} finally {
  await application?.close();
  await new Promise((done) => server.close(done));
}
