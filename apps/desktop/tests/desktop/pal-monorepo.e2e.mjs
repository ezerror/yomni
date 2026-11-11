import assert from "node:assert/strict";
import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { setupAdministrator } from "./account-pages.mjs";

const artifacts = resolve("artifacts/desktop");
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "pal-monorepo-"));
const errors = [];
let application;
try {
  application = await electron.launch({
    args: [resolve(".")],
    env: {
      ...process.env,
      YOMNI_DATA_DIR: data,
      ELECTRON_RENDERER_URL: "",
      TEMP: data,
      TMP: data,
      TMPDIR: data,
    },
  });
  const stderr = [];
  application
    .process()
    .stderr.on("data", (value) => stderr.push(value.toString()));
  let page = await application.firstWindow();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.pal?.projects, { timeout: 60000 });
  assert.equal(await application.evaluate(({ app }) => app.getName()), "Yomni");
  assert.equal(
    await application.evaluate(({ app }) => app.getPath("userData")),
    join(data, "runtime", "electron"),
  );

  if (
    await page.evaluate(
      async () => (await window.pal.userAccounts.session()).setupRequired,
    )
  ) {
    page = await setupAdministrator(application, page, {
      username: "pal-migration",
      displayName: "Yomni",
      password: "pal-migration-test-only",
    });
    page.on("pageerror", (error) => errors.push(error.message));
  }
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable({ timeout: 60000 });
  assert.ok(
    (await stat(join(data, "data", "accounts", "user-accounts.json"))).isFile(),
  );
  assert.ok((await stat(join(data, "workspaces", "default"))).isDirectory());
  const initial = await page.evaluate(() => window.pal.plugins.list("default"));
  for (const owner of [
    "pal.app-projects",
    "pal.app-conversations",
    "pal.app-shell",
    "pal.app-tools",
  ]) {
    const entry = initial.plugins.find(
      (plugin) => plugin.manifest.id === owner,
    );
    assert.equal(entry?.state, "active", JSON.stringify(entry));
  }
  await application.evaluate(({ dialog }, parent) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [parent],
    });
  }, data);
  const result = await page.evaluate(async () => {
    const unwrap = (value) => {
      if (!value.ok) throw new Error(JSON.stringify(value.error));
      return value.value;
    };
    const projectChanges = [];
    const conversationChanges = [];
    const stopProjects = window.pal.projects.onChanged(() =>
      projectChanges.push(true),
    );
    const stopConversations = window.pal.conversations.onChanged((value) =>
      conversationChanges.push(value),
    );
    try {
      await window.pal.projects.createDirectory("Yomni migration check");
      const projects = await window.pal.projects.list();
      const project = projects.items.find(
        (item) => item.name === "Yomni migration check",
      );
      if (!project)
        throw new Error("Created project is absent from the catalog");
      const conversation = unwrap(
        await window.pal.conversations.create(project.id),
      );
      unwrap(
        await window.pal.conversations.update(conversation.id, {
          title: "Yomni contract check",
        }),
      );
      unwrap(
        await window.pal.conversations.update(conversation.id, {
          pinned: true,
        }),
      );
      const stored = unwrap(
        await window.pal.conversations.get(conversation.id),
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      return {
        title: stored.title,
        projectId: stored.projectId,
        expectedProjectId: project.id,
        projectEvents: projectChanges.length,
        conversationEvents: conversationChanges.length,
      };
    } finally {
      stopProjects();
      stopConversations();
    }
  });
  assert.equal(result.title, "Yomni contract check");
  assert.equal(result.projectId, result.expectedProjectId);
  assert.ok(
    result.projectEvents > 0,
    "Project event reached the desktop through the public subscription",
  );
  assert.ok(
    result.conversationEvents >= 2,
    "Durable conversation updates reached the public subscription",
  );
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(data, "desktop.png") });
  await writeFile(join(data, "main-stderr.log"), stderr.join(""));
  await writeFile(
    join(data, "result.json"),
    JSON.stringify({ passed: true, ...result }, null, 2),
  );
  console.log(JSON.stringify({ passed: true, evidence: data }));
} finally {
  await application?.close();
}
