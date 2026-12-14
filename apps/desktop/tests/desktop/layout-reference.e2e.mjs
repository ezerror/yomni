import { _electron as electron, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "yomni-layout-reference-"));
const output = resolve("artifacts/desktop", `layout-reference-${Date.now()}`);
await mkdir(output, { recursive: true });
await mkdir(join(data, "plugins"));
await mkdir(join(data, "project"));
await mkdir(join(data, "sessions/conversations"), { recursive: true });
const now = new Date().toISOString();
const record = {
  id: randomUUID(),
  projectId: "default",
  title: "布局与正文排版参考",
  createdAt: now,
  updatedAt: now,
  messages: [
    {
      id: randomUUID(),
      role: "user",
      content: "请核对顶栏、项目图标和正文的字号与间距。",
      createdAt: now,
    },
    {
      id: randomUUID(),
      role: "assistant",
      content:
        "正文采用清晰的字号和行距。\n\n第二段用于检查段落之间的间距。\n\n- 侧栏宽度与收起阈值\n- 顶栏标题和项目入口",
      createdAt: now,
    },
  ],
};
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "布局参考项目",
        path: join(data, "project"),
        source: "builtin",
      },
    ],
  }),
);
await writeFile(
  join(data, "sessions/conversations", `${record.id}.json`),
  JSON.stringify(record),
);
const { messages, createdAt, ...summary } = record;
await writeFile(join(data, "sessions/index.json"), JSON.stringify([summary]));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1600, height: 1000 }),
  );
  await page.waitForFunction(() => Boolean(window.yomni));
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "zh-CN");
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "light" }));
  });
  await page.reload();
  await page
    .locator(".conversation-row")
    .filter({ hasText: record.title })
    .first()
    .click();
  await expect(
    page.locator(".message-row.assistant .message-content").first(),
  ).toBeVisible();
  await page.locator(".panel-toggle").click();
  await expect(
    page.locator(".panel-region-right .yomni-panel-dock-header"),
  ).toBeVisible();
  const geometry = await page.evaluate(() => {
    const size = (selector) =>
      document.querySelector(selector).getBoundingClientRect();
    const text = getComputedStyle(
      document.querySelector(".message-row.assistant .message-content"),
    );
    const dock = size(".panel-region-right .yomni-panel-dock-header");
    const top = size(".workspace > .topbar");
    return {
      dockHeight: dock.height,
      headerOffset: dock.bottom - top.bottom,
      corner: getComputedStyle(document.querySelector(".shell.yomni-chat-app"))
        .borderTopLeftRadius,
      activity: size(".activity-bar").width,
      commandsAtBottom: size(".window-titlebar").bottom === window.innerHeight,
      topbar: size(".workspace > .topbar").height,
      title: getComputedStyle(
        document.querySelector(".yomni-chat-topbar-title strong"),
      ).fontSize,
      titleWeight: getComputedStyle(
        document.querySelector(".yomni-chat-topbar-title strong"),
      ).fontWeight,
      titleLineHeight: getComputedStyle(
        document.querySelector(".yomni-chat-topbar-title strong"),
      ).lineHeight,
      body: text.fontSize,
      lineHeight: text.lineHeight,
    };
  });
  expect(geometry).toMatchObject({
    dockHeight: 52,
    headerOffset: 0,
    corner: "12px",
    activity: 52,
    commandsAtBottom: true,
    topbar: 52,
    title: "14px",
    titleWeight: "600",
    titleLineHeight: "19.6px",
    body: "14px",
    lineHeight: "22.75px",
  });
  await page.screenshot({ path: join(output, "light.png") });
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" })),
  );
  await page.reload();
  await page
    .locator(".conversation-row")
    .filter({ hasText: record.title })
    .first()
    .click();
  await expect(
    page.locator(".message-row.assistant .message-content").first(),
  ).toBeVisible();
  await page.screenshot({ path: join(output, "dark.png") });
  await page.evaluate(() =>
    localStorage.setItem(
      "yomni.theme",
      JSON.stringify({ mode: "light", contentSize: 18 }),
    ),
  );
  await page.reload();
  await page
    .locator(".conversation-row")
    .filter({ hasText: record.title })
    .first()
    .click();
  await expect
    .poll(() =>
      page
        .locator(".message-row.assistant .message-content")
        .first()
        .evaluate((el) => getComputedStyle(el).fontSize),
    )
    .toBe("18px");
  console.log(
    `PASS: desktop geometry, light/dark screenshots, custom body size; ${output}`,
  );
} finally {
  await app?.close();
}
