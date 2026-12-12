import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(import.meta.dirname, "../..");
const evidence = join(
  desktop,
  "artifacts/desktop",
  "worktree-group-" + Date.now(),
);
const profile = join(evidence, "profile");
const fixture = await mkdtemp(join(tmpdir(), "yomni-worktree-group-"));
const projectPath = join(fixture, "workspace");
const notes = join(fixture, "design-notes");
const branch = "feature/group";
const repositoryNames = ["api", "web"];
const bases = new Map();
const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
await mkdir(profile, { recursive: true });
await mkdir(notes);
await writeFile(
  join(notes, "notes.txt"),
  "Notes shared by both conversations.\n",
);
for (const name of repositoryNames) {
  const repo = join(projectPath, name);
  await mkdir(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "core.autocrlf", "false");
  await writeFile(join(repo, "fixture.txt"), name + " baseline\n");
  git(repo, "add", "fixture.txt");
  git(
    repo,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    name,
  );
  bases.set(name, git(repo, "rev-parse", "HEAD"));
}
const config = join(evidence, "config.yml");
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
let app,
  page,
  log = "";
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const panelId = (child = false) =>
  app.evaluate(async ({ webContents }, child) => {
    const views = webContents
      .getAllWebContents()
      .filter((view) => view.getURL().includes("/worktree-group.html"));
    // The source workspace contains two nested repositories. The child's primary directory is itself a repository.
    for (const view of views) {
      const primary = await view.executeJavaScript(
        'window.yomniPlugin.snapshot().then(s=>s.view.data?.repositories?.some(r=>r.id==="."))',
      );
      if (primary === child) return view.id;
    }
  }, child);
const panel = async (source, child = false) => {
  const id = await panelId(child);
  if (id)
    return app.evaluate(
      ({ webContents }, { id, source }) =>
        webContents.fromId(id)?.executeJavaScript(source, true),
      { id, source },
    );
};
const capture = async (name) => {
  await panel(
    "new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))",
  );
  const image = await app.evaluate(
    async ({ webContents }, id) => {
      const view = webContents.fromId(id);
      return (await view.capturePage()).toPNG().toString("base64");
    },
    await panelId(),
  );
  await writeFile(join(evidence, name), Buffer.from(image, "base64"));
};
try {
  app = await _electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => {
      log = (log + chunk).slice(-120000);
    });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await call("projectOperations", "importDirectory", {
    path: projectPath,
    displayName: "Worktree group fixture",
  });
  const project = (await call("projects", "list")).items.find(
    (item) => item.name === "Worktree group fixture",
  );
  await call("projectOperations", "select", { id: project.id });
  const parent = await call("workflowWrite", "create", { args: [project.id] });
  const parentTitle = "Create a worktree group";
  await call("workflowWrite", "appendMessage", {
    args: [
      parent.id,
      {
        id: randomUUID(),
        role: "user",
        content: parentTitle,
        createdAt: new Date().toISOString(),
      },
      project.id,
    ],
  });
  await page.reload();
  const goParent = async () => {
    await page
      .getByRole("button", { name: parentTitle, exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("tab", { name: parentTitle, exact: true }),
    ).toHaveAttribute("aria-selected", "true");
  };
  await goParent();
  const projectCard = page
    .getByRole("button", { name: /^(项目操作|Project actions)$/ })
    .and(page.locator(".yomni-capsule-button"))
    .last();
  const related = page.getByRole("button", {
    name: /^(关联目录|Related folders)$/,
  });
  const workspaceChoice = page.getByRole("button", {
    name: /^(选择工作区|Select workspace)$/,
  });
  await projectCard.click();
  await expect(workspaceChoice).toHaveText("workspace", { timeout: 15000 });
  await related.click();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, notes);
  await page
    .getByRole("menuitem", { name: /^(关联目录…|Attach folder…)$/ })
    .click();
  await related.click();
  await expect(
    page.getByRole("menuitem", { name: /design-notes/ }),
  ).toBeVisible({ timeout: 15000 });
  await page.keyboard.press("Escape");
  const groupAction = page.getByRole("button", {
    name: /^(多仓工作树|Multi-repository worktrees)$/,
  });
  await groupAction.click();
  if ((await projectCard.getAttribute("aria-expanded")) === "true")
    await projectCard.click();
  const toggles = 'Array.from(document.querySelectorAll("[role=switch]"))';
  await expect
    .poll(
      () => panel(toggles + '.map(t=>t.getAttribute("aria-label")).sort()'),
      { timeout: 30000 },
    )
    .toEqual(repositoryNames);
  await expect
    .poll(async () =>
      (
        await panel(
          'window.yomniPlugin.services.call("conversationFolders","list",{})',
        )
      ).map((folder) => resolve(folder.path)),
    )
    .toEqual([notes]);
  await panel(
    'const input=document.querySelector("form input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"feature/group");input.dispatchEvent(new Event("input",{bubbles:true}));',
  );
  // Exercise both selection states with the actual rendered switches.
  await panel(toggles + "[0].click()");
  await expect
    .poll(() => panel('document.querySelector("button[type=submit]").disabled'))
    .toBe(true);
  await panel(toggles + "[0].click()");
  await expect
    .poll(() => panel('document.querySelector("button[type=submit]").disabled'))
    .toBe(false);
  await capture("group-light.png");
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 820, 720);
  await expect
    .poll(() => panel('!!document.querySelector("[data-theme=dark]")'))
    .toBe(true);
  assert.ok(await panel("document.documentElement.scrollWidth <= innerWidth"));
  await capture("group-dark-narrow.png");
  await resizeNativeWorkbench(app, page, 1280, 800);
  await panel('document.querySelector("button[type=submit]").click()');
  const children = async () =>
    (await call("workflowQuery", "list", { args: [project.id] })).filter(
      (row) => row.id !== parent.id,
    );
  await expect
    .poll(async () => (await children()).map((item) => item.title), {
      timeout: 60000,
    })
    .toEqual([branch]);
  const [child] = await children();
  const childTab = page.getByRole("tab", { name: branch, exact: true });
  await expect(childTab).toHaveAttribute("aria-selected", "true", {
    timeout: 30000,
  });
  const childDoc = await call("workflowQuery", "get", { args: [child.id] });
  assert.equal(childDoc.messages.length, 0);
  const trees = new Map();
  const treeLists = new Map();
  for (const name of repositoryNames) {
    const repo = join(projectPath, name);
    const list = git(repo, "worktree", "list", "--porcelain", "-z");
    const entries = list.split("\0\0").filter(Boolean);
    assert.equal(entries.length, 2, list);
    const feature = entries.find((entry) =>
      entry.split("\0").includes("branch refs/heads/" + branch),
    );
    assert.ok(feature, list);
    const path = resolve(feature.split("\0")[0].slice("worktree ".length));
    assert.notEqual(path, repo);
    assert.equal(git(path, "branch", "--show-current"), branch);
    assert.equal(git(path, "rev-parse", "HEAD"), bases.get(name));
    assert.equal(
      await readFile(join(path, "fixture.txt"), "utf8"),
      name + " baseline\n",
    );
    assert.equal(git(repo, "branch", "--show-current"), "main");
    assert.equal(git(repo, "status", "--porcelain"), "");
    trees.set(name, path);
    treeLists.set(name, list);
  }
  const primary = [...trees].find(
    ([, path]) => path === resolve(childDoc.workspaceBinding.path),
  );
  assert.ok(primary, "Child primary workspace is one of the two new worktrees");
  const secondaryName = repositoryNames.find((name) => name !== primary[0]);
  await projectCard.click();
  await expect(groupAction).toBeEnabled();
  await expect(workspaceChoice).toHaveText(branch, { timeout: 15000 });
  await related.click();
  await expect(
    page.getByRole("menuitem", { name: new RegExp(secondaryName + "$") }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: /design-notes$/ }),
  ).toBeVisible();
  // The native-rendered card and its submenu animate on separate presentation layers.
  await page.waitForTimeout(450);
  await page.screenshot({
    path: join(evidence, "child-folders.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  if ((await projectCard.getAttribute("aria-expanded")) === "true")
    await projectCard.click();
  await expect(related).toBeHidden();
  await page.screenshot({
    path: join(evidence, "child-conversation.png"),
    animations: "disabled",
  });
  if (!(await groupAction.isVisible())) await projectCard.click();
  await groupAction.click();
  if ((await projectCard.getAttribute("aria-expanded")) === "true")
    await projectCard.click();
  const childFolders = () =>
    panel(
      'window.yomniPlugin.services.call("conversationFolders", "list", {})',
      true,
    );
  await expect
    .poll(
      async () =>
        ((await childFolders()) ?? [])
          .map((folder) => resolve(folder.path))
          .sort(),
      { timeout: 30000 },
    )
    .toEqual([trees.get(secondaryName), notes].sort());
  await goParent();
  const tab = page.getByRole("tab", {
    name: /^(多仓工作树|Multi-repository worktrees)$/,
  });
  if (await tab.count()) await tab.last().click();
  else {
    await projectCard.click();
    await groupAction.click();
  }
  await expect
    .poll(() => panel('document.querySelector("section")?.innerText'), {
      timeout: 30000,
    })
    .toContain(branch);
  await capture("reopen-group.png");
  await panel('document.querySelector("section button").click()');
  await expect(childTab).toHaveAttribute("aria-selected", "true", {
    timeout: 30000,
  });
  assert.deepEqual(
    (await children()).map((item) => item.id),
    [child.id],
  );
  for (const name of repositoryNames)
    assert.equal(
      git(join(projectPath, name), "worktree", "list", "--porcelain", "-z"),
      treeLists.get(name),
    );
  assert.equal(
    await readFile(join(notes, "notes.txt"), "utf8"),
    "Notes shared by both conversations.\n",
  );
  console.log("PASS", evidence);
} catch (error) {
  await writeFile(join(evidence, "diagnostics.log"), log);
  if (page)
    await page
      .screenshot({ path: join(evidence, "failure.png") })
      .catch(() => {});
  console.error(
    "Evidence",
    evidence,
    await panel("document.body.innerText").catch(() => ""),
  );
  throw error;
} finally {
  await app?.close();
}
