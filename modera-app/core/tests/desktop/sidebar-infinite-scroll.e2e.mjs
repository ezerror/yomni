import { setupAdministrator } from "./account-pages.mjs";
import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-sidebar-scroll-"));
const artifacts = resolve("artifacts/desktop", `sidebar-scroll-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
await mkdir(join(data, "plugins"));
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
const records = Array.from({ length: 105 }, (_, index) => {
  const updatedAt = new Date(Date.now() - index * 60_000).toISOString();
  return {
    id: randomUUID(),
    projectId: "independent",
    title: `滚动会话 ${index + 1}`,
    createdAt: updatedAt,
    updatedAt,
    messages: [],
  };
});
await mkdir(join(data, "scroll-project"));
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "independent",
    items: [
      {
        id: "scroll-project",
        name: "滚动项目",
        path: join(data, "scroll-project"),
        source: "local",
      },
    ],
  }),
);
const projectRecords = records.slice(0, 45).map((record, index) => ({
  ...record,
  id: randomUUID(),
  projectId: "scroll-project",
  title: `项目会话 ${index + 1}`,
}));
const pinnedRecords = records.slice(0, 2).map((record, index) => ({
  ...record,
  id: randomUUID(),
  title: `置顶会话 ${index + 1}`,
  pinned: true,
}));
for (const record of [...records, ...projectRecords, ...pinnedRecords]) {
  await writeFile(
    join(data, "sessions", "conversations", `${record.id}.json`),
    JSON.stringify(record),
  );
}
await writeFile(
  join(data, "sessions", "index.json"),
  JSON.stringify([...records, ...projectRecords, ...pinnedRecords]),
);
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
let page;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  page = await setupAdministrator(app, await app.firstWindow(), {
    username: "scroll-test",
    password: "Scroll-test-1234",
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => Boolean(window.modera));
  await page.setViewportSize({ width: 1100, height: 600 });
  await page.evaluate(() => {
    localStorage.setItem("modera.locale", "zh-CN");
    localStorage.setItem("modera.sidebar.recent-projects", "false");
  });
  await page.reload();
  const sidebar = page.locator(".app-sidebar");
  const scroller = sidebar.locator(".app-sidebar-work-scroll");
  const rows = sidebar
    .locator(".conversation-list-heading.has-new-conversation")
    .locator("..")
    .locator("..")
    .locator(".conversation-row");
  await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(20);
  const assertFirstGroupAtTop = async () => {
    await scroller.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect
      .poll(() =>
        scroller.evaluate((element) => {
          const first = element.firstElementChild;
          return Math.abs(
            first.getBoundingClientRect().top -
              element.getBoundingClientRect().top,
          );
        }),
      )
      .toBeLessThanOrEqual(1);
  };
  await expect(
    scroller.locator(".conversation-list-heading").first(),
  ).toContainText("置顶");
  await assertFirstGroupAtTop();
  await expect(sidebar.locator(".conversation-list-more")).toHaveCount(0);
  const scrollbarStyle = () =>
    scroller.evaluate((element) => {
      const thumb = getComputedStyle(element, "::-webkit-scrollbar-thumb");
      return {
        width: getComputedStyle(element, "::-webkit-scrollbar").width,
        button: getComputedStyle(element, "::-webkit-scrollbar-button").display,
        track: getComputedStyle(element, "::-webkit-scrollbar-track")
          .backgroundColor,
        thumb: thumb.backgroundColor,
        radius: thumb.borderRadius,
        standardColor: getComputedStyle(element).scrollbarColor,
      };
    });
  await page.mouse.move(700, 100);
  const idle = await scrollbarStyle();
  assert.equal(idle.width, "4px");
  const rightGap = await scroller.evaluate((element) => {
    const sidebar = element.closest(".app-sidebar");
    return (
      sidebar.getBoundingClientRect().right -
      element.getBoundingClientRect().right
    );
  });
  assert.ok(
    Math.abs(rightGap) <= 1,
    "Scrollbar gutter must touch the sidebar's right edge",
  );
  assert.equal(idle.button, "none");
  assert.equal(idle.track, "rgba(0, 0, 0, 0)");
  assert.equal(idle.thumb, "rgba(0, 0, 0, 0)");
  assert.equal(idle.radius, "999px");
  assert.equal(idle.standardColor, "auto");
  await page.screenshot({ path: join(artifacts, "scrollbar-idle-light.png") });
  await scroller.hover();
  assert.notEqual((await scrollbarStyle()).thumb, idle.thumb);
  assert.equal((await scrollbarStyle()).standardColor, "auto");
  await page.screenshot({ path: join(artifacts, "scrollbar-hover-light.png") });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  assert.notEqual((await scrollbarStyle()).thumb, idle.thumb);
  await page.screenshot({ path: join(artifacts, "scrollbar-hover-dark.png") });
  await page.mouse.move(700, 100);
  assert.equal((await scrollbarStyle()).thumb, idle.thumb);
  await rows.first().locator(".conversation").focus();
  assert.notEqual((await scrollbarStyle()).thumb, idle.thumb);
  await page.evaluate(() => {
    document.activeElement?.blur();
    document.documentElement.dataset.theme = "light";
  });
  // A tall viewport must fill itself without a click or scroll event.
  const initialCount = await rows.count();
  await page.setViewportSize({ width: 1100, height: 1600 });
  await expect.poll(() => rows.count()).toBeGreaterThan(initialCount);
  await page.screenshot({ path: join(artifacts, "tall-auto-fill.png") });
  await page.setViewportSize({ width: 1100, height: 800 });
  // Opening the first row must not pull the scroller back during later batches.
  await rows.first().locator(".conversation").click();
  while ((await rows.count()) < records.length) {
    const previous = await rows.count();
    const before = await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    await expect.poll(() => rows.count()).toBeGreaterThan(previous);
    assert.ok(
      (await scroller.evaluate((element) => element.scrollTop)) >= before - 2,
      "Loading a batch must preserve the scroll position",
    );
  }
  await expect(rows).toHaveCount(records.length);
  await expect(sidebar.locator(".conversation-list-sentinel")).toHaveCount(0);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(rows.last()).toBeVisible();
  await page.screenshot({ path: join(artifacts, "all-conversations.png") });
  // Project children also use the shared scroller and refill on reopening.
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  const tree = sidebar.locator(
    '.project-tree[data-project-id="scroll-project"]',
  );
  const projectButton = tree.getByRole("button", {
    name: "滚动项目",
    exact: true,
  });
  if ((await projectButton.getAttribute("aria-expanded")) === "true")
    await projectButton.click();
  await projectButton.click();
  const projectRows = tree.locator(".conversation-row");
  await expect(projectRows).toHaveCount(5);
  while ((await projectRows.count()) < projectRecords.length) {
    const previous = await projectRows.count();
    await tree.getByRole("button", { name: "显示更多", exact: true }).click();
    await expect(projectRows).toHaveCount(
      Math.min(previous + 10, projectRecords.length),
    );
  }
  await expect(projectRows).toHaveCount(projectRecords.length);
  await expect(tree.locator(".conversation-list-sentinel")).toHaveCount(0);
  await projectButton.click();
  await expect(projectRows).toHaveCount(0);
  await projectButton.click();
  await expect(projectRows).toHaveCount(5);
  await page.screenshot({ path: join(artifacts, "project-show-more.png") });
  // With no pinned conversations, the project group also starts at the top.
  await page.evaluate(
    async (ids) => {
      for (const id of ids) {
        await window.modera.conversations.update(id, { pinned: false });
      }
    },
    pinnedRecords.map((record) => record.id),
  );
  await page.reload();
  await expect(scroller.locator(".project-picker").first()).toBeVisible();
  await expect(
    scroller.locator(".conversation-list-heading").first(),
  ).not.toContainText("置顶");
  await assertFirstGroupAtTop();
  assert.deepEqual(errors, []);
  console.log(`Sidebar infinite scroll passed. Evidence: ${artifacts}`);
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.close();
}
