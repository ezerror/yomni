import { setupAdministrator } from "./account-pages.mjs";
import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-sidebar-organization-"));
const artifacts = resolve(
  "artifacts/desktop",
  `sidebar-organization-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
await mkdir(join(data, "plugins"));
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
const projects = Array.from({ length: 5 }, (_, i) => ({
  id: `project-${i}`,
  name: `Project ${i + 1}`,
  path: join(data, `project-${i}`),
  source: "local",
}));
for (const project of projects) await mkdir(project.path);
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({ activeId: "independent", items: projects }),
);
const records = Array.from({ length: 28 }, (_, i) => ({
  id: randomUUID(),
  projectId: i < 25 ? "project-0" : "independent",
  title: `Chat ${i + 1}`,
  createdAt: new Date(Date.now() - i * 60000).toISOString(),
  updatedAt: new Date(Date.now() - i * 60000).toISOString(),
  messages: [],
}));
for (const record of records)
  await writeFile(
    join(data, "sessions", "conversations", `${record.id}.json`),
    JSON.stringify(record),
  );
await writeFile(join(data, "sessions", "index.json"), JSON.stringify(records));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
try {
  app = await electron.launch({
    args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  page = await setupAdministrator(app, await app.firstWindow(), {
    username: "sidebar-test",
    password: "Sidebar-test-1234",
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => Boolean(window.modera));
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.evaluate(() => {
    localStorage.setItem("modera.locale", "en");
    localStorage.setItem("modera.sidebar.recent-projects", "false");
  });
  await page.reload();
  const sidebar = page.locator(".app-sidebar");
  const project = (id) => sidebar.locator(`[data-project-id="${id}"]`);
  const section = (id) => sidebar.locator(`[data-sidebar-section="${id}"]`);
  const projectRow = (id) => project(id).locator(".project-drag-row");
  const organization = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem("modera.sidebar.organization") ?? "null"),
    );
  await expect(sidebar.locator(".project-tree")).toHaveCount(5);
  await expect(
    sidebar.getByRole("button", { name: "View all projects", exact: true }),
  ).toHaveCount(0);
  // Project pagination is explicit even with enough vertical space for many rows.
  await project("project-0").locator(".project-select").click();
  const chats = project("project-0").locator(".conversation-row");
  await expect(chats).toHaveCount(5);
  await project("project-0")
    .getByRole("button", { name: "Show more", exact: true })
    .click();
  await expect(chats).toHaveCount(15);
  await project("project-0")
    .getByRole("button", { name: "Show more", exact: true })
    .click();
  await expect(chats).toHaveCount(25);
  await expect(
    project("project-0").getByRole("button", {
      name: "Show more",
      exact: true,
    }),
  ).toHaveCount(0);
  // Dragging from the default recent mode changes the shared chat sort to manual.
  await chats.nth(2).dragTo(chats.first(), { targetPosition: { x: 80, y: 2 } });
  await expect(chats.first()).toContainText("Chat 3");
  assert.equal(
    await page.evaluate(() =>
      localStorage.getItem("modera.sidebar.project-sort"),
    ),
    "manual",
  );
  // Both pin scopes go through the real renderer menu and persisted host API.
  const pin = async (label) => {
    await chats.filter({ hasText: "Chat 5" }).click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Pin scope", exact: true })
      .hover();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };
  await pin("Pin in project");
  await expect(chats.first()).toContainText("Chat 5");
  await expect(section("pinned")).toHaveCount(0);
  await expect
    .poll(
      async () =>
        JSON.parse(
          await readFile(
            join(data, "sessions", "conversations", `${records[4].id}.json`),
            "utf8",
          ),
        ).pinScope,
    )
    .toBe("project");
  await pin("Pin globally");
  await expect(section("pinned")).toContainText("Chat 5");
  await project("project-0").locator(".project-select").click();
  // Edge drops reorder; center drops prompt, with cancel leaving state untouched.
  await projectRow("project-4").dragTo(projectRow("project-1"), {
    targetPosition: { x: 80, y: 2 },
  });
  assert.deepEqual((await organization()).projectOrder, [
    "project-0",
    "project-4",
    "project-1",
    "project-2",
    "project-3",
  ]);
  const beforeGroup = await organization();
  await projectRow("project-1").dragTo(projectRow("project-2"));
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(await organization(), beforeGroup);
  await projectRow("project-1").dragTo(projectRow("project-2"));
  await page
    .getByRole("textbox", { name: "Section name", exact: true })
    .fill("Work");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const groupId = (await organization()).sections[0].id;
  await expect(section(groupId).locator(".project-tree")).toHaveCount(2);
  assert.equal(
    await section(groupId).evaluate((element) =>
      element.parentElement.classList.contains("app-sidebar-work-scroll"),
    ),
    true,
  );
  // Native drag starts on each heading; the marker and saved order must agree.
  await section(groupId)
    .locator(".mu-animated-sidebar-group-label")
    .dragTo(section("pinned"), { targetPosition: { x: 100, y: 2 } });
  assert.equal((await organization()).sectionOrder[0], groupId);
  await section("recent")
    .locator(".conversation-list-heading")
    .dragTo(section(groupId), { targetPosition: { x: 100, y: 2 } });
  assert.equal((await organization()).sectionOrder[0], "recent");
  await section("projects")
    .locator(".mu-animated-sidebar-group-label")
    .dragTo(section("recent"), { targetPosition: { x: 100, y: 2 } });
  assert.equal((await organization()).sectionOrder[0], "projects");
  // Membership can move into and out of a section, including empty groups.
  await projectRow("project-3").dragTo(
    section(groupId).locator(".mu-animated-sidebar-group-heading"),
  );
  await expect(section(groupId).locator(".project-tree")).toHaveCount(3);
  await projectRow("project-3").dragTo(
    section("projects").locator(".mu-animated-sidebar-group-heading"),
  );
  await expect(section(groupId).locator(".project-tree")).toHaveCount(2);
  const saved = await organization();
  await page.reload();
  await expect(section(groupId).locator(".project-tree")).toHaveCount(2);
  assert.deepEqual(await organization(), saved);
  await expect(section("pinned")).toContainText("Chat 5");
  await project("project-0").locator(".project-select").click();
  await expect(chats).toHaveCount(5);
  await expect(chats.first()).toContainText("Chat 3");
  await expect(
    project("project-0").getByRole("button", {
      name: "Show more",
      exact: true,
    }),
  ).toBeVisible();
  await expect
    .poll(() =>
      project("project-0")
        .locator(".project-conversations")
        .evaluate((element) => getComputedStyle(element).opacity),
    )
    .toBe("1");
  await page.screenshot({
    path: join(artifacts, "sidebar-organization-light.png"),
  });
  await section(groupId)
    .getByRole("button", { name: "Section actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Rename section", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Section name", exact: true })
    .fill("Workspace");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    section(groupId).locator(".mu-animated-sidebar-group-label"),
  ).toContainText("Workspace");
  await section(groupId)
    .getByRole("button", { name: "Section actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Remove section", exact: true })
    .click();
  await expect(section(groupId)).toHaveCount(0);
  await expect(section("projects").locator(".project-tree")).toHaveCount(5);
  assert.deepEqual((await organization()).projectSections, {});
  assert.deepEqual(errors, []);
  console.log(`Sidebar organization passed. Evidence: ${artifacts}`);
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.close();
}
