import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-review-host-"));
const artifacts = resolve("artifacts/review-performance/host-profile");
await mkdir(artifacts, { recursive: true });
const workspace = join(data, "workspace");
await mkdir(workspace);
const git = (...args) =>
  execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" });
git("init", "-b", "main");
git("config", "user.name", "Review fixture");
git("config", "user.email", "fixture@example.invalid");
await writeFile(join(workspace, "help.md"), "# Help\r\nOld text\r\n");
for (let i = 0; i < 4; i++)
  await writeFile(
    join(workspace, `file-${i}.js`),
    Array.from({ length: 600 }, (_, n) => `const value${n} = ${n};`).join("\n"),
  );
git("add", ".");
git("commit", "-m", "Initial docs");
await writeFile(join(workspace, "help.md"), "# Help\r\nUpdated text\r\n");
for (let i = 0; i < 4; i++)
  await writeFile(
    join(workspace, `file-${i}.js`),
    Array.from({ length: 600 }, (_, n) => `const value${n} = ${n};`).join(
      "\n",
    ) + '\nconsole.log("changed");\n',
  );
const bundled = await prepareBundledPlugins(["yomni.git"], join(data, "bundle"));
await mkdir(join(data, "plugins"));
await cp(join(bundled, "git"), join(data, "plugins/git"), { recursive: true });
if (
  process.env.YOMNI_TEST_REVIEW_DIRECTORY ??
  process.env.YOMNI_TEST_REVIEW_DIRECTORY
) {
  const source = resolve(
    process.env.YOMNI_TEST_REVIEW_DIRECTORY ??
      process.env.YOMNI_TEST_REVIEW_DIRECTORY,
  );
  await Promise.all(
    ["package.json", "yomni-manifest.json"].map((file) =>
      cp(join(source, `${file}`), join(data, `plugins/git/${file}`)),
    ),
  );
  await cp(join(source, "dist"), join(data, "plugins/git/dist"), {
    recursive: true,
  });
}
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Review project",
        source: "local",
        path: workspace,
      },
    ],
  }),
);
const id = randomUUID(),
  now = new Date().toISOString();
await mkdir(join(data, "sessions/conversations"), { recursive: true });
const session = {
  id,
  projectId: "default",
  title: "Review host fixture",
  createdAt: now,
  updatedAt: now,
  messages: [
    { id: randomUUID(), role: "user", content: "Review files", createdAt: now },
    {
      id: randomUUID(),
      role: "assistant",
      content: "Review fixture",
      createdAt: now,
    },
  ],
};
await writeFile(
  join(data, "sessions/conversations", id + ".json"),
  JSON.stringify(session),
);
await writeFile(
  join(data, "sessions/index.json"),
  JSON.stringify([
    { id, projectId: "default", title: session.title, updatedAt: now },
  ]),
);
// Use the production main/preload/renderer, but isolate data and keep test windows hidden.
const bootstrap = join(data, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import {app,BrowserWindow} from "electron";app.setPath("userData",process.env.YOMNI_TEST_DATA);app.on("browser-window-created",(_,window)=>window.webContents.setBackgroundThrottling(false));BrowserWindow.prototype.show=function(){};BrowserWindow.prototype.showInactive=function(){};await import(${JSON.stringify(pathToFileURL(resolve("out/main/index.js")).href)});`,
);
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_PLUGINS_DIR: join(data, "plugins"),
  YOMNI_CONFIG: "",
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const errors = [];
try {
  let code = await (
    await import("node:fs/promises")
  ).readFile(bootstrap, "utf8");
  code = code.replace(
    "await import(",
    `
    const cp=await import('node:child_process');const mod=await import('node:module');const spawn=cp.default.spawn;globalThis.profile=[];
    cp.default.spawn=function(command,args,options){const row={type:'spawn',command,args,start:performance.now()};globalThis.profile.push(row);const child=spawn.apply(this,arguments);child.on('exit',()=>row.exit=performance.now());child.on('close',()=>row.end=performance.now());return child};mod.syncBuiltinESMExports();
    const {ipcMain}=await import('electron');const handle=ipcMain.handle.bind(ipcMain);ipcMain.handle=(channel,fn)=>handle(channel,async(...args)=>{if(channel!=='plugins:host-panel-call')return fn(...args);const row={type:'ipc',channel,start:performance.now()};globalThis.profile.push(row);try{return await fn(...args)}finally{row.end=performance.now()}});
    await import(`,
  );
  await writeFile(bootstrap, code);
  app = await electron.launch({ args: [bootstrap], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await page.waitForFunction(() => !!window.yomni);
  if (
    await page.evaluate(
      async () => (await window.yomni.userAccounts.session()).setupRequired,
    )
  )
    await page.evaluate(
      (password) =>
        window.yomni.userAccounts.setup({
          username: "review-test",
          displayName: "Review test",
          password,
        }),
      randomUUID(),
    );
  await expect
    .poll(() =>
      app.windows().some((p) => p.url().endsWith("/renderer/index.html")),
    )
    .toBe(true);
  page = app.windows().find((p) => p.url().endsWith("/renderer/index.html"));
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.evaluate(async () => {
    const ticket = await window.yomni.plugins.prepareEnable("yomni.git", true);
    await window.yomni.plugins.setEnabled("yomni.git", true, ticket.value.token);
  });
  await page
    .locator(".project-row")
    .getByRole("button", { name: "Review project", exact: true })
    .first()
    .click();
  await page
    .locator(".conversation-row")
    .filter({ hasText: session.title })
    .first()
    .click();
  await page.locator(".panel-toggle").click();
  await page
    .getByRole("button", { name: /变更审查|Change Review/ })
    .first()
    .click();
  const host = page
    .locator("[data-host-plugin-panel]")
    .filter({ visible: true });
  const trigger = host.getByRole("button", {
    name: /审查范围|Review scope/,
    exact: true,
  });
  await expect(trigger).toBeVisible();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const metrics = async () =>
    Object.fromEntries(
      (await cdp.send("Performance.getMetrics")).metrics.map((m) => [
        m.name,
        m.value,
      ]),
    );
  const rows = [];
  for (const kind of [
    "unstaged",
    "turn",
    "uncommitted",
    "turn",
    "uncommitted",
    "turn",
    "uncommitted",
  ]) {
    await trigger.click();
    await page.waitForTimeout(250);
    const label = {
      turn: /最近一轮|上一轮|Last turn/,
      uncommitted: /未提交|Uncommitted/,
      unstaged: /未暂存|Unstaged/,
      staged: /已暂存|Staged/,
    }[kind];
    const option = host.getByRole("menuitem", { name: label, exact: true });
    await expect(option).toBeVisible();
    await app.evaluate(() => {
      globalThis.profile = [];
    });
    const before = await metrics();
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.start");
    const timing = await option.evaluate(async (el) => {
      let root = el.getRootNode();
      const panel = root.querySelector(".review-app");
      const label = root.querySelector(".review-scope-menu button");
      const content = root.querySelector(".review-main");
      const previous = label.textContent;
      const start = performance.now();
      let labelAt,
        mutationAt = start,
        maxGap = 0,
        running = true,
        last = start;
      const observer = new MutationObserver(() => {
        mutationAt = performance.now();
        if (label.textContent !== previous && !labelAt)
          labelAt = performance.now();
      });
      observer.observe(panel, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      const frames = (t) => {
        maxGap = Math.max(maxGap, t - last);
        last = t;
        if (running) requestAnimationFrame(frames);
      };
      requestAnimationFrame(frames);
      el.click();
      await new Promise((r) => setTimeout(r, 2800));
      running = false;
      observer.disconnect();
      return {
        labelBefore: previous,
        labelAfter: label.textContent,
        body: panel.textContent.slice(0, 300),
        labelMs: labelAt ? labelAt - start : null,
        lastDomMutationMs: mutationAt - start,
        maxFrameGapMs: maxGap,
      };
    });
    const cpu = await cdp.send("Profiler.stop");
    await writeFile(
      join(artifacts, kind + "-cpu.json"),
      JSON.stringify(cpu.profile),
    );
    const after = await metrics();
    const main = await app.evaluate(() => globalThis.profile);
    rows.push({
      kind,
      ...timing,
      scriptMs: 1000 * (after.ScriptDuration - before.ScriptDuration),
      layoutMs: 1000 * (after.LayoutDuration - before.LayoutDuration),
      main,
    });
    console.log(
      JSON.stringify({
        ...rows.at(-1),
        main: main
          .filter((x) => x.type === "ipc")
          .map((x) => ({ ms: x.end - x.start })),
        gitCount: main.filter(
          (x) => x.type === "spawn" && String(x.command).includes("git"),
        ).length,
      }),
    );
  }
  const fileTimes = [];
  const fileList = host.getByRole("button", {
    name: /^(文件列表|File list)$/,
    exact: true,
  });
  if ((await fileList.getAttribute("aria-pressed")) !== "true")
    await fileList.click();
  for (let index = 0; index < 8; index++) {
    const path = `file-${index % 2 ? 0 : 1}.js`;
    const item = host
      .locator(".review-retained:not([inert])")
      .getByRole("treeitem", { name: new RegExp(path.replace(".", "\\.")) });
    fileTimes.push(
      await item.evaluate(async (element, path) => {
        let root = element.getRootNode();
        while (!root.querySelector(".review-app") && root.host)
          root = root.host.getRootNode();
        const main = root.querySelector(
          ".review-retained:not([inert]) .review-main",
        );
        const section = [...main.querySelectorAll(".review-section")].find(
          (node) => node.dataset.file === path,
        );
        const descriptor = Object.getOwnPropertyDescriptor(
          Element.prototype,
          "scrollTop",
        );
        const start = performance.now();
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            delete main.scrollTop;
            reject(Error("File navigation did not align"));
          }, 5000);
          Object.defineProperty(main, "scrollTop", {
            configurable: true,
            get: () => descriptor.get.call(main),
            set: (value) => {
              descriptor.set.call(main, value);
              if (
                Math.abs(
                  section.getBoundingClientRect().top -
                    main.getBoundingClientRect().top,
                ) < 4
              ) {
                clearTimeout(timer);
                delete main.scrollTop;
                resolve(performance.now() - start);
              }
            },
          });
          element.click();
        });
      }, path),
    );
  }
  console.log(
    "Warm review file event-to-aligned-scroll (ms):",
    JSON.stringify(fileTimes),
  );
  await writeFile(
    join(artifacts, "results.json"),
    JSON.stringify({ rows, fileTimes, errors }, null, 2),
  );
} finally {
  if (app) await app.close();
  console.log("Isolated data: " + data);
}
