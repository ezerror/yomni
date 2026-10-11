import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-notifications-e2e-"));
const fixture = join(data, "plugins", "notice");
await mkdir(join(fixture, "ui"), { recursive: true });
await writeFile(
  join(fixture, "plugin.json"),
  JSON.stringify({
    apiVersion: 1,
    id: "test.notices",
    name: "Test notices",
    version: "1.0.0",
    main: "index.cjs",
    permissions: ["notifications.show"],
    extensions: ["panel"],
    frontends: { panel: { root: "ui", entry: "index.html" } },
  }),
);
await writeFile(
  join(fixture, "index.cjs"),
  `exports.activate = async function(host) {
    const interaction = await require(${JSON.stringify(bundledPluginPath("interaction/dist/index.cjs"))}).activate(host);
    return { ui: [{ id:'test.notices.panel', slot:'panel', frontend:'panel', requiredPermissions:[], launcher:{title:'Test notices',icon:'box'}, actions:['publish','settle','ask'],
      async act(action,context) {
        if(action.id==='publish') await host.notifications.publish(JSON.parse(action.value),context);
        else if(action.id==='ask') void interaction.tools[0].execute({question:'Which output would you like?',options:['Markdown','HTML'],multiple:true},{...context,toolCallId:'e2e-question',runId:'e2e-run'})
          .then(answer => host.notifications.publish({title:'Answer received',body:JSON.stringify(answer),key:'answer-received'},context));
        else await host.notifications.update(action.value,{pending:false},{projectId:context.projectId});
      }, async render(request,context) { return {title:'Test notices',data:{sessionId:context.sessionId},children:[]}; } }] };
  }`,
);
await writeFile(
  join(fixture, "ui", "index.html"),
  '<!doctype html><html><body><button id="native">Native plugin surface</button><script>window.moderaPlugin.ready()</script></body></html>',
);
const artifacts = resolve("artifacts/desktop/notifications");
await mkdir(artifacts, { recursive: true });
const app = await electron.launch({
  args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: join(data, "plugins"),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.waitForFunction(() => !!window.modera?.notifications);
  // A DOM-visible button can still be clipped by the sidebar's overflow.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const entry = document.querySelector(
          ".activity-bar-footer .notification-entry",
        );
        const footer = document.querySelector(".activity-bar-footer");
        if (!entry || !footer) return false;
        const button = entry.getBoundingClientRect();
        const container = footer.getBoundingClientRect();
        return (
          button.width > 0 &&
          button.left >= container.left &&
          button.right <= container.right + 1
        );
      }),
    )
    .toBe(true);
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "test.notices",
      null,
      true,
    );
    if (!ticket.ok) throw Error(ticket.error.message);
    const result = await window.modera.plugins.setEnabled(
      "test.notices",
      null,
      true,
      ticket.value.token,
    );
    if (!result.ok) throw Error(result.error.message);
    const projects = await window.modera.projects.list();
    const status = (
      await window.modera.plugins.list(projects.activeId)
    ).plugins.find((item) => item.manifest.id === "test.notices");
    if (status.state !== "active") throw Error(JSON.stringify(status));
  });
  const scope = await page.evaluate(async () => {
    const project = await window.modera.projects.list();
    const conversation = await window.modera.conversations.create(
      project.activeId,
    );
    if (!conversation.ok) throw Error(conversation.error.message);
    return { projectId: project.activeId, sessionId: conversation.value.id };
  });
  const publish = async (input) =>
    page.evaluate(
      async ({ input, scope }) => {
        await window.modera.plugins.uiRequest({
          id: "test.notices.panel",
          sessionId: scope.sessionId,
          locale: "zh-CN",
          action: { id: "publish", value: JSON.stringify(input) },
        });
      },
      { input, scope },
    );
  await page.bringToFront();
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.show();
    window.focus();
  });
  await publish({
    title: "Background export complete",
    body: "Report is ready",
    key: "export",
  });
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await window.modera.notifications.snapshot()).items.length,
      ),
    )
    .toBe(1);
  await expect
    .poll(() =>
      app
        .context()
        .pages()
        .some((page) => page.url().endsWith("#notification-overlay")),
    )
    .toBe(true);
  const overlay = app
    .context()
    .pages()
    .find((page) => page.url().endsWith("#notification-overlay"));
  const screenshot = async (filename) => {
    // Native capture can return the previous composited frame just after a theme update.
    await overlay.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    let bytes = [];
    await expect
      .poll(async () => {
        bytes = await app.evaluate(async ({ webContents }) => {
          const view = webContents
            .getAllWebContents()
            .find((view) => view.getURL().endsWith("#notification-overlay"));
          return Array.from((await view.capturePage()).toPNG());
        });
        return bytes.length;
      })
      .toBeGreaterThan(0);
    await writeFile(join(artifacts, filename), Buffer.from(bytes));
  };
  overlay.on("pageerror", (error) => errors.push(String(error)));
  await expect(overlay.locator(".mu-notification-banner")).toBeVisible();
  await expect(overlay.locator(".mu-notification-card")).toContainText(
    "Background export complete",
  );
  await screenshot("banner-light.png");
  await publish({ title: "Duplicate", body: "", key: "export" });
  assert.equal(
    await page.evaluate(
      async () => (await window.modera.notifications.snapshot()).items.length,
    ),
    1,
  );
  await page.locator(".notification-entry").click();
  await expect(overlay.locator(".notification-center")).toBeVisible();
  await expect(
    overlay.getByRole("button", { name: "待处理", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await overlay.getByRole("button", { name: "全部已读", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await window.modera.notifications.snapshot()).items.every(
          (item) => item.read,
        ),
      ),
    )
    .toBe(true);
  await expect(
    overlay.locator(".notification-center-list > .mu-notification-card"),
  ).toHaveCount(0);
  await overlay.getByRole("button", { name: "全部", exact: true }).click();
  await expect(overlay.getByLabel("已阅", { exact: true })).toBeVisible();
  await overlay.getByRole("button", { name: "消息设置", exact: true }).click();
  await expect(
    page.getByText("所有项目共用。提醒关闭后，消息仍会保存在消息中心。"),
  ).toBeVisible();
  await page.evaluate(() => window.modera.notifications.context({}));
  await publish({
    title: "Waiting for answer",
    body: "Choose an option",
    key: "question",
    pending: true,
    target: { type: "conversation", sessionId: scope.sessionId },
  });
  await expect(overlay.locator(".mu-notification-banner")).toContainText(
    "Waiting for answer",
  );
  const pending = await page.evaluate(async () =>
    (await window.modera.notifications.snapshot()).items.find(
      (item) => item.pending,
    ),
  );
  await page.evaluate(
    (id) => window.modera.notifications.change(id, "read"),
    pending.id,
  );
  assert.equal(
    await page.evaluate(
      async () =>
        (await window.modera.notifications.snapshot()).items.find(
          (item) => item.pending,
        )?.read,
    ),
    true,
  );
  await expect(
    page.evaluate(
      (id) => window.modera.notifications.change(id, "remove"),
      pending.id,
    ),
  ).rejects.toThrow("待处理");
  await overlay.getByRole("button", { name: "前往处理", exact: true }).click();
  assert.equal(
    await page.evaluate(
      async (id) =>
        (await window.modera.notifications.snapshot()).items.find(
          (item) => item.id === id,
        )?.pending,
      pending.id,
    ),
    true,
  );
  // Opening an item only marks it read; no decision was approved by navigation.
  assert.equal(
    await page.evaluate(
      async () =>
        (await window.modera.notifications.snapshot()).items.find(
          (item) => item.pending,
        )?.id,
    ),
    pending.id,
  );
  await page.evaluate(
    async ({ id, scope }) =>
      window.modera.plugins.uiRequest({
        id: "test.notices.panel",
        sessionId: scope.sessionId,
        locale: "zh-CN",
        action: { id: "settle", value: id },
      }),
    { id: pending.id, scope },
  );
  assert.equal(
    await page.evaluate(async () =>
      (await window.modera.notifications.snapshot()).items.some(
        (item) => item.pending,
      ),
    ),
    false,
  );
  await page.evaluate(() => window.modera.notifications.context({}));
  // A native guest can publish using its host-derived owner/project, but cannot update another owner.
  await page.evaluate(async (scope) => {
    await window.modera.plugins.uiRequest({
      id: "test.notices.panel",
      sessionId: scope.sessionId,
      locale: "zh-CN",
      action: { id: "ask" },
    });
  }, scope);
  await expect(overlay.locator(".mu-notification-form")).toBeVisible();
  await overlay.getByRole("button", { name: "提交回答", exact: true }).click();
  await expect(overlay.getByRole("alert")).toContainText("required");
  await overlay
    .getByRole("checkbox", { name: "Markdown", exact: true })
    .check();
  await overlay.getByRole("checkbox", { name: "HTML", exact: true }).check();
  await overlay
    .getByRole("textbox", { name: "补充回答" })
    .fill("Include a summary");
  await expect
    .poll(() =>
      overlay.locator(".mu-notification-banner").evaluate((element) => {
        const banner = element.getBoundingClientRect();
        const title = element
          .querySelector(".mu-notification-title")
          .getBoundingClientRect();
        const submit = element
          .querySelector("button[data-variant=primary]")
          .getBoundingClientRect();
        return (
          banner.height > 220 && title.top >= 0 && submit.bottom <= innerHeight
        );
      }),
    )
    .toBe(true);
  await overlay.locator(".mu-notification-banner").evaluate((element) => {
    element.scrollTop = 0;
  });
  await screenshot("interactive-light.png");
  await page.evaluate(() =>
    localStorage.setItem("modera.theme", JSON.stringify({ mode: "dark" })),
  );
  await expect(overlay.locator(".notification-overlay-ui")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await screenshot("interactive-dark.png");
  // Dismiss only hides the card. Its actual question is still awaiting a response.
  await overlay.getByRole("button", { name: "关闭提醒", exact: true }).click();
  const questionId = await page.evaluate(
    async () =>
      (await window.modera.notifications.snapshot()).items.find(
        (item) => item.pending,
      )?.id,
  );
  assert.ok(questionId);
  await page.evaluate(() => window.modera.notifications.center(true));
  await expect(overlay.locator(".notification-center")).toBeVisible();
  await expect(overlay.locator(".mu-notification-form")).toBeVisible();
  await overlay
    .getByRole("checkbox", { name: "Markdown", exact: true })
    .check();
  await overlay.getByRole("checkbox", { name: "HTML", exact: true }).check();
  await overlay
    .getByRole("textbox", { name: "补充回答" })
    .fill("Include a summary");
  await overlay.getByRole("button", { name: "提交回答", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await window.modera.notifications.snapshot()).items.find(
            (item) => item.key === "answer-received",
          )?.body,
      ),
    )
    .toContain('"selectedOptions":["Markdown","HTML"]');
  const completed = await page.evaluate(
    async (id) =>
      (await window.modera.notifications.snapshot()).items.find(
        (item) => item.id === id,
      ),
    questionId,
  );
  assert.equal(completed.pending, false);
  await expect(
    page.evaluate(
      ({ id, actionId }) =>
        window.modera.notifications.action(id, actionId, {
          selected: ["0"],
          text: "",
        }),
      { id: questionId, actionId: `answer:${scope.sessionId}:e2e-question` },
    ),
  ).rejects.toThrow("已结束");
  await overlay.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(() =>
    localStorage.setItem("modera.theme", JSON.stringify({ mode: "light" })),
  );
  const mountedSurface = await page.evaluate(
    async (scope) =>
      window.modera.surfaces.mount({
        id: "test.notices.panel",
        sessionId: scope.sessionId,
        locale: "zh-CN",
      }),
    scope,
  );
  const nativeEval = (script) =>
    app.evaluate(async ({ webContents }, code) => {
      const guest = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith("df-plugin-ui:"));
      return guest?.executeJavaScript(code);
    }, script);
  await expect
    .poll(() => nativeEval("!!window.moderaPlugin?.notifications"))
    .toBe(true);
  await nativeEval(
    `window.moderaPlugin.notifications.publish({title:'Native notice',body:'From a sandboxed panel',key:'native'})`,
  );
  await expect(overlay.locator(".mu-notification-banner")).toContainText(
    "Native notice",
  );
  const onTop = await app.evaluate(({ BrowserWindow }) => {
    const children = BrowserWindow.getAllWindows()[0].contentView.children;
    return children
      .at(-1)
      .webContents.getURL()
      .endsWith("#notification-overlay");
  });
  assert.equal(
    onTop,
    true,
    "global banner must stay above native plugin views",
  );
  await page.evaluate(async () => {
    const snapshot = await window.modera.notifications.snapshot();
    await window.modera.notifications.preferences({
      ...snapshot.preferences,
      doNotDisturb: true,
    });
  });
  await publish({ title: "Quiet notice", body: "", key: "quiet" });
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await window.modera.notifications.snapshot()).items.some(
          (item) => item.title === "Quiet notice",
        ),
      ),
    )
    .toBe(true);
  await page.evaluate(() => window.modera.notifications.center(true));
  await overlay.getByRole("button", { name: "全部", exact: true }).click();
  await expect(
    overlay.locator(".notification-center-list > .mu-notification-card"),
  ).toHaveCount(6);
  await expect(overlay.locator(".mu-notification-stack-footer")).toHaveCount(0);
  await expect(
    overlay.locator(".notification-center header button"),
  ).toHaveCount(3);
  const fits = await overlay.evaluate(
    () => document.body.scrollWidth <= innerWidth,
  );
  assert.equal(
    fits,
    true,
    "overlay must not inherit the host body minimum width",
  );
  await screenshot("center-light.png");
  const stamp = overlay
    .locator('.mu-notification-state-badge[data-state="processed"]')
    .first();
  await stamp.scrollIntoViewIfNeeded();
  const stampsInside = await overlay
    .locator(".mu-notification-state-badge")
    .evaluateAll((stamps) =>
      stamps.every((stamp) => {
        const badge = stamp.getBoundingClientRect(),
          card = stamp.closest(".mu-notification-card").getBoundingClientRect();
        return (
          badge.left >= card.left &&
          badge.right <= card.right &&
          badge.top >= card.top &&
          badge.bottom <= card.bottom &&
          getComputedStyle(stamp).transform !== "none"
        );
      }),
    );
  assert.ok(
    stampsInside,
    "Tilted status stamps must stay entirely inside their cards",
  );
  await screenshot("status-stamp-light.png");
  await page.evaluate(() => {
    const preferences = JSON.parse(
      localStorage.getItem("modera.theme") || "{}",
    );
    localStorage.setItem(
      "modera.theme",
      JSON.stringify({ ...preferences, mode: "dark" }),
    );
  });
  await expect(overlay.locator(".notification-overlay-ui")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await screenshot("center-dark.png");
  await screenshot("status-stamp-dark.png");
  await overlay.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(async () => {
    const snapshot = await window.modera.notifications.snapshot();
    await window.modera.notifications.preferences({
      ...snapshot.preferences,
      doNotDisturb: false,
    });
  });
  await publish({
    title: "First simultaneous notice",
    body: "First",
    key: "burst-one",
  });
  await publish({
    title: "Second simultaneous notice",
    body: "Second",
    key: "burst-two",
  });
  await expect(
    overlay.locator(".notification-banner-list .mu-notification-card"),
  ).toHaveCount(2);
  await expect(
    overlay.getByText("First simultaneous notice", { exact: true }),
  ).toBeVisible();
  await expect(
    overlay.getByText("Second simultaneous notice", { exact: true }),
  ).toBeVisible();
  await screenshot("simultaneous-dark.png");
  await overlay
    .locator(".mu-notification-banner")
    .filter({ hasText: "Second simultaneous notice" })
    .getByRole("button", { name: "关闭提醒", exact: true })
    .click();
  await expect(
    overlay.locator(".notification-banner-list .mu-notification-card"),
  ).toHaveCount(1);
  await expect(
    overlay.getByText("First simultaneous notice", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => window.modera.notifications.dismiss());
  await page.evaluate((id) => window.modera.surfaces.close(id), mountedSurface);
  await page.mouse.move(600, 50);
  await page.locator(".notification-entry").hover();
  // Keep the pointer on the bell through the old hide/reopen cycle.
  await page.waitForTimeout(700);
  const previewBounds = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const view = window.contentView.children.find((child) =>
      child.webContents?.getURL().endsWith("#notification-overlay"),
    );
    return view && { visible: view.getVisible(), bounds: view.getBounds() };
  });
  const bellBounds = await page.locator(".notification-entry").boundingBox();
  assert.ok(
    previewBounds?.visible &&
      previewBounds.bounds.x >= bellBounds.x + bellBounds.width,
    JSON.stringify(previewBounds),
  );
  await expect(
    overlay.locator(".notification-preview .mu-notification-stack"),
  ).toHaveAttribute("data-expanded", "false");
  await overlay.locator(".mu-notification-stack-footer").hover();
  await expect(
    overlay.locator(".notification-preview .mu-notification-stack"),
  ).toHaveAttribute("data-expanded", "true");
  await screenshot("preview-dark.png");
  await expect(overlay.locator(".notification-preview")).not.toContainText(
    "Background export complete",
  );
  await overlay.getByRole("button", { name: /查看待处理/ }).click();
  await expect(overlay.locator(".notification-center")).toBeVisible();
  await expect(
    overlay.getByRole("button", { name: "待处理", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const attentionCount = await page.evaluate(
    async () =>
      (await window.modera.notifications.snapshot()).items.filter(
        (item) => item.pending || (!item.read && !item.resolvedAt),
      ).length,
  );
  await expect(
    overlay.locator(".notification-center-list > .mu-notification-card"),
  ).toHaveCount(attentionCount);
  await overlay.getByRole("button", { name: "全部", exact: true }).click();
  await expect(
    overlay.getByLabel("已处理", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    overlay.locator(".notification-center-list > .mu-notification-card"),
  ).toHaveCount(8);
  await expect(overlay.locator(".mu-notification-stack-footer")).toHaveCount(0);
  assert.deepEqual(errors, []);
  await overlay.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(
    (scope) => window.modera.notifications.context(scope),
    scope,
  );
  await publish({
    title: "Already visible question",
    body: "Shown in this conversation",
    key: "visible-question",
    pending: true,
    target: { type: "conversation", sessionId: scope.sessionId },
  });
  const visibleRequest = await page.evaluate(async () =>
    (await window.modera.notifications.snapshot()).items.find(
      (item) => item.key === "visible-question",
    ),
  );
  assert.equal(visibleRequest.read, true);
  assert.equal(visibleRequest.pending, true);
  const overlayVisible = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children.some(
      (view) =>
        view.webContents?.getURL().endsWith("#notification-overlay") &&
        view.getVisible(),
    ),
  );
  assert.equal(
    overlayVisible,
    false,
    "a request in the focused conversation must not open a reminder",
  );
  await page.evaluate(
    async ({ id, scope }) =>
      window.modera.plugins.uiRequest({
        id: "test.notices.panel",
        sessionId: scope.sessionId,
        locale: "zh-CN",
        action: { id: "settle", value: id },
      }),
    { id: visibleRequest.id, scope },
  );
  const saved = JSON.parse(
    await readFile(join(data, "system-notifications.json"), "utf8"),
  );
  assert.equal(saved.items.length, 9);
  console.log(
    "Notification center, persistence, dedupe, pending state, navigation, frontend publish, native layering and DND passed.",
  );
  console.log("Screenshots:", artifacts);
} finally {
  await app.close();
}
