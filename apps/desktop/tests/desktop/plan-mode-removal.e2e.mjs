import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { workspacePage } from "./account-pages.mjs";

const artifacts = resolve(
  "artifacts/desktop",
  `plan-mode-removal-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const errors = [];
let app;
let page;
const launch = async () => {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_DATA_DIR: data,
      YOMNI_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
};
const observe = (target) => {
  target.on("pageerror", (error) => errors.push(error.message));
};
try {
  await launch();
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  // Synthetic local account in the isolated acceptance profile.
  await account.evaluate(() =>
    window.yomni.userAccounts.setup({
      username: "plan-removal-test",
      displayName: "Acceptance",
      password: "isolated-test-password-123",
    }),
  );
  page = await workspacePage(app);
  observe(page);
  await expect(page.locator(".composer textarea")).toBeVisible();
  const created = await page.evaluate(async () => {
    const result = await window.yomni.conversations.create("default");
    if (!result.ok) throw new Error("Could not create fixture conversation");
    return result.value;
  });
  await app.close();
  app = undefined;
  const file = join(
    data,
    "data/conversations/conversations",
    `${created.id}.json`,
  );
  const saved = { ...created };
  saved.title = "Historic plan";
  saved.messages = [
    {
      id: "historical-user",
      role: "user",
      content: "Prepare an existing plan",
      executionMode: "plan",
      createdAt: new Date().toISOString(),
    },
    {
      id: "historical-assistant",
      role: "assistant",
      content:
        "<proposed_plan>\n# Saved outline\n\nKeep the saved content.\n</proposed_plan>",
      createdAt: new Date().toISOString(),
    },
  ];
  await mkdir(join(data, "data/conversations/conversations"), {
    recursive: true,
  });
  await writeFile(file, JSON.stringify(saved));
  await writeFile(
    join(data, "data/conversations/index.json"),
    JSON.stringify([
      {
        id: saved.id,
        projectId: saved.projectId,
        title: saved.title,
        updatedAt: saved.updatedAt,
      },
    ]),
  );
  await launch();
  page = await workspacePage(app);
  observe(page);
  await page.getByText("Historic plan", { exact: true }).first().click();
  await expect(page.locator(".message-row.assistant")).toContainText(
    "Keep the saved content.",
  );
  await expect(page.locator(".composer-mode-chip")).toHaveCount(0);
  await expect(
    page.locator(".plan-document, .plan-side-panel, .yomni-plan-approval"),
  ).toHaveCount(0);

  await page.evaluate(
    async ({ sessionId }) => {
      const account = await window.yomni.userAccounts.session();
      const key = JSON.stringify([account.user.id, "default", sessionId]);
      const tab = {
        key: "obsolete-plan-tab",
        id: "host.plan-document",
        title: "Obsolete plan panel",
        sessionId,
        frontend: false,
        plan: { messageId: "historical-assistant", content: "Saved outline" },
      };
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("yomni-panel-workspaces", 1);
        request.onupgradeneeded = () =>
          request.result.createObjectStore("workspaces");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        const transaction = db.transaction("workspaces", "readwrite");
        transaction.objectStore("workspaces").put(
          {
            version: 1,
            tabs: [tab],
            layout: {
              regions: { right: { kind: "pane", id: "right" }, bottom: null },
              paneTabs: { right: [tab.key] },
              activeTabs: { right: tab.key },
              focusedPane: "right",
              visible: { right: true, bottom: false },
              expandedRegion: null,
            },
          },
          key,
        );
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      db.close();
    },
    { sessionId: created.id },
  );
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible();
  await expect(
    page.getByText("Obsolete plan panel", { exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".message-row.assistant")).toContainText(
    "Keep the saved content.",
  );

  for (const [locale, theme, width] of [
    ["en", "light", 1280],
    ["zh-CN", "dark", 760],
    ["zh-CN", "light", 1280],
    ["en", "dark", 760],
  ]) {
    await app
      .browserWindow(page)
      .then((window) =>
        window.evaluate((window, width) => window.setSize(width, 860), width),
      );
    await page.evaluate(
      ({ locale, theme }) => {
        localStorage.setItem("yomni.locale", locale);
        const preferences = JSON.parse(
          localStorage.getItem("yomni.theme") ?? "{}",
        );
        localStorage.setItem(
          "yomni.theme",
          JSON.stringify({ ...preferences, mode: theme }),
        );
      },
      { locale, theme },
    );
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const input = page.locator(".composer textarea");
    await input.fill("/");
    const commands = page.locator("#composer-command-list");
    await expect(commands).toBeVisible();
    await expect(commands).toContainText("/goal");
    await expect(commands).not.toContainText("/plan");
    await page.waitForTimeout(350);
    await page.screenshot({
      path: join(artifacts, `${locale}-${theme}-${width}-commands.png`),
    });
    await input.press("Escape");
    await expect(commands).toHaveCount(0);
    await input.fill("/goal");
    await input.press("Enter");
    await expect(page.locator(".composer-mode-chip")).toHaveCount(1);
    await page.locator(".composer-mode-chip button").click();
    await expect(page.locator(".composer-mode-chip")).toHaveCount(0);
    await input.fill("/plan");
    await expect(commands.getByRole("option")).toHaveCount(0);
    await input.press("Escape");
    await input.fill("");
    await expect(page.locator(".message-row.assistant")).toContainText(
      "Keep the saved content.",
    );
  }
  expect(errors).toEqual([]);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "historic-message",
          "obsolete-panel",
          "slash-menu",
          "goal-enter-exit",
          "themes-locales-widths",
        ],
        modelRequests: 0,
        pageErrors: errors,
        profile: data,
      },
      null,
      2,
    ),
  );
  console.log(`Plan mode removal desktop acceptance passed: ${artifacts}`);
} catch (error) {
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await app?.close();
}
