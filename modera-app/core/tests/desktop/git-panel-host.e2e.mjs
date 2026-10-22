import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const data = await mkdtemp(join(tmpdir(), "pal-review-host-"));
const artifacts = resolve("artifacts/desktop/git-panel-host");
await mkdir(artifacts, { recursive: true });
const workspace = join(data, "workspace");
await mkdir(workspace);
const git = (...args) =>
  execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" });
git("init", "-b", "main");
git("config", "user.name", "Review fixture");
git("config", "user.email", "fixture@example.invalid");
await writeFile(join(workspace, "help.md"), "# Help\r\nOld text\r\n");
git("add", ".");
git("commit", "-m", "Initial docs");
await writeFile(join(workspace, "help.md"), "# Help\r\nUpdated text\r\n");
const bundled = await prepareBundledPlugins(["pal.git"], join(data, "bundle"));
await mkdir(join(data, "plugins"));
await cp(join(bundled, "git"), join(data, "plugins/git"), { recursive: true });
if (process.env.PAL_TEST_REVIEW_DIRECTORY) {
  const source = resolve(process.env.PAL_TEST_REVIEW_DIRECTORY);
  await Promise.all(
    ["package.json", "pal-manifest.json"].map((file) =>
      cp(join(source, `${file}`), join(data, `plugins/git/${file}`)),
    ),
  );
  await cp(join(source, "dist"), join(data, "plugins/git/dist"), {
    recursive: true,
  });
}
const fileTool = {
  id: "navigation_read",
  title: "Read directory",
  description: "Fixture directory listing",
  inputSchema: { type: "object" },
  requiredPermissions: [],
  presentation: {
    kind: "file",
    icon: "folder",
    tone: "blue",
    targets: ["path"],
  },
};
// Two independent providers exercise generic selection, with no official-plugin special case.
for (const name of ["first", "second"]) {
  const directory = join(data, "plugins", `test-${name}`);
  await mkdir(directory);
  const command = {
    id: `test.${name}.open`,
    title: `${name} viewer`,
    visibility: "public",
    requiredPermissions: [],
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  };
  const capabilities =
    name === "first"
      ? [
          {
            id: "test.first.preview",
            version: 1,
            title: "Custom preview",
            inputSchema: { type: "object" },
          },
        ]
      : [];
  const providers = [
    {
      id: `test.${name}.viewer`,
      capability: "pal.files.open",
      version: 1,
      title: `${name} viewer`,
      command: command.id,
    },
    ...(name === "first"
      ? [
          {
            id: "test.first.custom",
            capability: "test.first.preview",
            version: 1,
            title: "Custom viewer",
            command: command.id,
          },
        ]
      : []),
  ];
  await writePluginPackage(join(directory), {
    apiVersion: 1,
    id: `test.${name}`,
    name: `${name} viewer`,
    version: "0.1.0",
    main: "index.cjs",
    permissions: [],
    tools: name === "first" ? [fileTool] : [],
    extensions: ["pal.ui.panel"],
    contributions: ["commands", "providers", "capabilities"],
    activationScope: "scoped",
    declarations: {
      provides: {
        commands: [command],
        capabilities,
        providers,
        ui: [{ id: `test.${name}.panel`, slot: "pal.ui.panel" }],
      },
      consumes: {
        capabilities: [
          { id: "pal.files.open", version: 1, reason: "Preview test files" },
        ],
      },
    },
  });
  await writeFile(
    join(directory, "index.cjs"),
    `module.exports={activate:async(ctx)=>({capabilities:${JSON.stringify(capabilities)},commands:[{...${JSON.stringify(command)},run:async(input,execution)=>{await ctx.panels.open("test.${name}.panel",JSON.stringify(input),execution.context);return {opened:true}}}],providers:${JSON.stringify(providers)},tools:${name === "first" ? "[{definition:" + JSON.stringify(fileTool) + ",execute:async()=>null}]" : "[]"},ui:[{id:"test.${name}.panel",slot:"pal.ui.panel",scope:"conversation",launcher:{title:"${name} viewer",icon:"file"},requiredPermissions:[],render:async(request)=>({title:"${name} viewer",children:[{type:"text",text:"${name}:"+JSON.parse(request.resource).path}]})}]})};`,
  );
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
const callId = randomUUID();
session.messages[1].toolCalls = [
  {
    id: callId,
    name: "navigation_read",
    title: "Read directory",
    input: { path: workspace },
  },
];
session.messages.push(
  {
    id: randomUUID(),
    role: "tool",
    toolCallId: callId,
    createdAt: now,
    content: JSON.stringify({
      type: "directory",
      path: workspace,
      entries: [{ name: "help.md", type: "file" }],
    }),
  },
  {
    id: randomUUID(),
    role: "assistant",
    content: "Directory listed",
    createdAt: now,
  },
);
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
  `import {app,BrowserWindow} from "electron";app.setPath("userData",process.env.MODERA_TEST_DATA);app.on("browser-window-created",(_,window)=>window.webContents.setBackgroundThrottling(false));BrowserWindow.prototype.show=function(){};BrowserWindow.prototype.showInactive=function(){};await import(${JSON.stringify(pathToFileURL(resolve("out/main/index.js")).href)});`,
);
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  MODERA_CONFIG: "",
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const errors = [];
try {
  app = await electron.launch({ args: [bootstrap], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await page.waitForFunction(() => !!window.modera);
  if (
    await page.evaluate(
      async () => (await window.modera.userAccounts.session()).setupRequired,
    )
  )
    await page.evaluate(
      (password) =>
        window.modera.userAccounts.setup({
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
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.git",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "pal.git",
      null,
      true,
      ticket.value.token,
    );
  });
  await page.evaluate(async () => {
    for (const id of ["test.first", "test.second"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }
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
  const projectMenu = page.locator(".project-row .mu-menu-trigger").first();
  await projectMenu.click();
  await expect(page.locator(".mu-menu-panel[role=menu]").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(projectMenu).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  await page.waitForTimeout(400);
  const evidence = await host.evaluate((host) => {
    const root = host.shadowRoot,
      button = root.querySelector(".review-scope-menu button"),
      popup = root.querySelector(".mu-popover-morph");
    const ancestors = [];
    for (let el = host; el; el = el.parentElement) {
      const s = getComputedStyle(el);
      ancestors.push({
        class: el.className,
        contain: s.contain,
        containerType: s.containerType,
        transform: s.transform,
        filter: s.filter,
        overflow: s.overflow,
      });
    }
    return {
      expanded: button?.getAttribute("aria-expanded"),
      trigger: button?.getBoundingClientRect().toJSON(),
      popup: popup?.getBoundingClientRect().toJSON(),
      popupStyle: popup
        ? {
            display: getComputedStyle(popup).display,
            opacity: getComputedStyle(popup).opacity,
          }
        : null,
      ancestors,
    };
  });
  await writeFile(
    join(artifacts, "menu-reproduction.json"),
    JSON.stringify({ data, errors, evidence }, null, 2),
  );
  await page.screenshot({ path: join(artifacts, "scope-menu.png") });
  console.log(JSON.stringify(evidence));
  const popup = host.locator(".mu-popover-morph").last();
  await expect(popup).toHaveCSS("opacity", "1");
  expect(await popup.evaluate((node) => node.matches(":popover-open"))).toBe(
    true,
  );
  await expect(popup).toHaveCSS("clip-path", "none");
  await page.screenshot({ path: join(artifacts, "scope-menu-visible.png") });
  const bounds = await popup.boundingBox(),
    viewport = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
    }));
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
  await expect(
    host.getByRole("menuitem", { name: /未提交|Uncommitted/, exact: true }),
  ).toBeVisible();
  await host
    .getByRole("menuitem", { name: /未暂存|Unstaged/, exact: true })
    .click();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toContainText(/未暂存|Unstaged/);
  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  const options = host.getByRole("button", {
    name: /查看选项|View options/,
    exact: true,
  });
  await options.click();
  const optionsPopup = host.locator(".mu-popover-morph").last();
  await expect(optionsPopup).toHaveCSS("opacity", "1");
  await expect(optionsPopup).toHaveCSS("clip-path", "none");
  expect(
    await optionsPopup.evaluate((node) => node.matches(":popover-open")),
  ).toBe(true);
  const optionsBounds = await optionsPopup.boundingBox();
  expect(optionsBounds.x + optionsBounds.width).toBeLessThanOrEqual(
    viewport.width,
  );
  await page.screenshot({ path: join(artifacts, "options-menu-visible.png") });
  await expect(
    host.getByRole("menuitem", { name: /词级差异|Word diffs/, exact: true }),
  ).toBeVisible();
  await host
    .getByRole("menuitem", {
      name: /忽略空白差异|Ignore whitespace/,
      exact: true,
    })
    .click();
  await expect(options).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  await host
    .getByRole("menuitem", { name: /分支对比|Branch comparison/, exact: true })
    .click();
  await expect(trigger).toContainText(/分支对比|Branch comparison/);
  await expect(host.locator(".review-empty")).toContainText(
    /选择目标分支|Select a target branch/,
  );
  await host
    .getByRole("button", {
      name: /选择目标分支|Select target branch/,
      exact: true,
    })
    .click();
  await expect(
    host.getByRole("menuitem", {
      name: /无可选分支|No available branches/,
      exact: true,
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  git("branch", "topic");
  await host.getByRole("button", { name: /刷新|Refresh/, exact: true }).click();
  await host
    .getByRole("button", {
      name: /选择目标分支|Select target branch/,
      exact: true,
    })
    .click();
  await host.getByRole("menuitem", { name: "topic", exact: true }).click();
  await expect(host.locator(".review-branch-row")).toContainText("topic");
  await expect(host.locator(".review-empty")).toContainText(
    /暂无变更|No changes/,
  );
  await trigger.click();
  await host
    .getByRole("menuitem", { name: /未提交|Uncommitted/, exact: true })
    .click();
  const choices = await page.evaluate(
    (sessionId) => window.modera.plugins.defaultProviders("default", sessionId),
    id,
  );
  expect(choices[0].providers.map((item) => item.id).sort()).toEqual([
    "test.first.viewer",
    "test.second.viewer",
  ]);
  await page.evaluate(
    (sessionId) =>
      window.modera.plugins.setDefaultProvider({
        capability: "pal.files.open",
        version: 1,
        provider: "test.first.viewer",
        projectId: "default",
        sessionId,
      }),
    id,
  );
  await host
    .getByRole("button", { name: /打开文件|Open file/, exact: true })
    .click();
  await expect(
    page.getByText(`first:${join(workspace, "help.md")}`, { exact: true }),
  ).toBeVisible();
  await page.evaluate(async (sessionId) => {
    await window.modera.plugins.setDefaultProvider({
      capability: "pal.files.open",
      version: 1,
      provider: "test.second.viewer",
      projectId: "default",
      sessionId,
    });
    await window.modera.plugins.hostCommandExecute({
      id: "pal.files.open",
      input: { path: "help.md" },
      projectId: "default",
      sessionId,
    });
  }, id);
  await expect(
    page.getByText(`second:${join(workspace, "help.md")}`, { exact: true }),
  ).toBeVisible();
  const toolLink = page.getByRole("link", { name: "help.md", exact: true });
  if (!(await toolLink.isVisible())) {
    const activity = page.locator(".mu-agent-activity-toggle").first();
    if (await activity.count()) await activity.click();
    const group = page.locator(".process-group-toggle").first();
    if (await group.count()) await group.click();
    const summary = page.locator(".mu-tool-execution-summary").first();
    if (!(await toolLink.isVisible()) && (await summary.count()))
      await summary.click();
  }
  await toolLink.click();
  await expect(
    page.getByText(`second:${join(workspace, "help.md")}`, { exact: true }),
  ).toBeVisible();
  // Existing tabs survive a default switch. Disabling providers affects future opens only.
  await expect(
    page.getByText("first viewer", { exact: true }).first(),
  ).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("pal.open-settings")),
  );
  await expect(
    page.getByRole("combobox", { name: "Custom preview", exact: true }),
  ).toBeVisible();
  const defaults = page.getByRole("combobox", {
    name: "Open files",
    exact: true,
  });
  await expect(defaults).toContainText("second viewer");
  await defaults.click();
  await page.getByRole("option", { name: "first viewer", exact: true }).click();
  await expect(defaults).toContainText("first viewer");
  await expect
    .poll(() =>
      page.evaluate(
        (sessionId) =>
          window.modera.plugins
            .defaultProviders("default", sessionId)
            .then((items) => items[0].selected),
        id,
      ),
    )
    .toBe("test.first.viewer");
  await page.screenshot({ path: join(artifacts, "default-providers.png") });
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("test.first", null, false),
  );
  await expect(defaults).toContainText(
    /默认提供者不可用|Default provider unavailable/,
  );
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("test.second", null, false),
  );
  await expect(
    page.getByText(/Open files: (没有可用提供者|No provider available)/, {
      exact: true,
    }),
  ).toBeVisible();

  expect(errors).toEqual([]);
  console.log(
    "PASS: real host menus, review/tool file routing, default-provider settings and disabled-provider states",
  );
} finally {
  if (page)
    await page
      .screenshot({ path: join(artifacts, "final.png") })
      .catch(() => {});
  if (app) await app.close();
  console.log("Isolated data: " + data);
}
