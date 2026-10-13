import { _electron as electron, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-taskbar-unread-"));
const artifacts = resolve("artifacts/desktop", "taskbar-unread-" + Date.now());
await mkdir(artifacts, { recursive: true });
await mkdir(join(data, "plugins"));
await mkdir(join(data, "project"));
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
const now = new Date().toISOString();
const records = ["任务栏未读回归", "已归档", "已隐藏", "后台回复回归"].map(
  (title, index) => ({
    id: randomUUID(),
    projectId: "default",
    title,
    createdAt: now,
    updatedAt: now,
    messages: [],
    ...(index === 1 ? { archived: true } : index === 2 ? { hidden: true } : {}),
  }),
);
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "测试项目",
        path: join(data, "project"),
        source: "builtin",
      },
    ],
  }),
);
await writeFile(join(data, "sessions", "index.json"), JSON.stringify(records));
for (const record of records) {
  await writeFile(
    join(data, "sessions", "conversations", record.id + ".json"),
    JSON.stringify(record),
  );
}
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.taskbarUpdates = [];
    const original = BrowserWindow.prototype.setOverlayIcon;
    BrowserWindow.prototype.setOverlayIcon = function (image, description) {
      globalThis.taskbarUpdates.push({
        description,
        empty: image === null,
        size: image?.getSize(),
        png: image?.toPNG().toString("base64"),
      });
      return original.call(this, image, description);
    };
  });
  await page.evaluate(
    (ids) => {
      localStorage.setItem("modera.locale", "zh-CN");
      localStorage.setItem(
        "modera.conversations.unread",
        JSON.stringify([...ids, "deleted-id"]),
      );
    },
    records.slice(0, 3).map((record) => record.id),
  );
  await page.reload();
  const latest = () => app.evaluate(() => globalThis.taskbarUpdates.at(-1));
  await expect
    .poll(async () => (await latest())?.description)
    .toBe("1 个未读对话");
  const badge = await latest();
  expect(badge.size).toEqual({ width: 64, height: 64 });
  await writeFile(
    join(artifacts, "badge-1.png"),
    Buffer.from(badge.png, "base64"),
  );
  await page
    .getByRole("button", { name: "任务栏未读回归", exact: true })
    .first()
    .click();
  await expect.poll(async () => (await latest())?.empty).toBe(true);
  const row = page
    .locator(".conversation-row")
    .filter({
      has: page.getByRole("button", { name: "任务栏未读回归", exact: true }),
    })
    .first();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "标记为未读", exact: true }).click();
  await expect
    .poll(async () => (await latest())?.description)
    .toBe("1 个未读对话");
  await page.reload();
  await expect
    .poll(async () => (await latest())?.description)
    .toBe("1 个未读对话");
  await page
    .getByRole("button", { name: "任务栏未读回归", exact: true })
    .first()
    .click();
  await expect.poll(async () => (await latest())?.empty).toBe(true);
  await page.evaluate(() => window.modera.desktopShell.setUnreadCount(100));
  await expect
    .poll(async () => (await latest())?.description)
    .toBe("100 个未读对话");
  await writeFile(
    join(artifacts, "badge-99-plus.png"),
    Buffer.from((await latest()).png, "base64"),
  );
  await page.evaluate(() => window.modera.desktopShell.setUnreadCount(0));
  await expect.poll(async () => (await latest())?.empty).toBe(true);
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    const window = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().includes("/index.html"),
    );
    window.webContents.send("runs:event", {
      type: "run.completed",
      sessionId,
      runId: "taskbar-background-fixture",
      eventSequence: 1,
    });
  }, records[3].id);
  await expect
    .poll(async () => (await latest())?.description)
    .toBe("1 个未读对话");
  await page
    .getByRole("button", { name: "后台回复回归", exact: true })
    .first()
    .click();
  await expect.poll(async () => (await latest())?.empty).toBe(true);
  expect(errors).toEqual([]);
  console.log(
    "PASS: native Windows overlay, persisted unread filtering, reading/marking unread, startup unread restore, 99+, background completion and clearing. Artifacts: " +
      artifacts,
  );
} finally {
  await app.close();
}
