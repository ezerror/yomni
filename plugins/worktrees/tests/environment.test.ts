import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simpleGit } from "simple-git";
import type { PluginUiRequest, ToolContext } from "@yomni/contracts";
import { ComposerSettingsStore } from "../src/composer-settings";
import { worktreeEnvironment } from "../src/environment";
import { WorktreeManager } from "../src/worktrees";

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "yomni-environment-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new WorktreeManager(join(root, "state"), join(root, "trees"));
  const settings = new ComposerSettingsStore(join(root, "state"));
  const view = worktreeEnvironment(manager, settings);
  const context = {
    projectId: "project",
    workspacePath: root,
    runId: "test",
    signal: new AbortController().signal,
  } as ToolContext;
  const request: PluginUiRequest = {
    id: view.id,
    sessionId: "",
    locale: "en",
  };
  return { root, manager, settings, view, context, request };
}

test("a welcome page without a project renders a disabled local environment without storage or Git reads", async (t) => {
  const h = await fixture(t);
  const unexpected = async () => {
    assert.fail("An unbound environment must not read project settings or Git");
  };
  h.settings.read = unexpected;
  h.manager.isRepository = unexpected;
  h.manager.currentBranch = unexpected;
  h.manager.listBranches = unexpected;
  const { projectId: _, ...withoutProject } = h.context;
  const { workspacePath: __, ...withoutDirectory } = withoutProject;
  for (const context of [withoutProject, withoutDirectory]) {
    for (let refresh = 0; refresh < 3; refresh++) {
      const result = await h.view.render(h.request, context);
      assert.equal(result.badge, "此计算机");
      assert.equal(result.children.length, 1);
      assert.equal(result.children[0]?.type, "toggle");
      if (result.children[0]?.type !== "toggle")
        assert.fail("Expected worktree toggle");
      assert.equal(result.children[0].checked, false);
      assert.equal(result.children[0].disabled, true);
    }
  }
});

test("ordinary folders keep the local environment available without looking up branches", async (t) => {
  const h = await fixture(t);
  let branchReads = 0;
  h.manager.currentBranch = async () => {
    branchReads++;
    throw new Error("A plain folder has no branch");
  };
  for (let refresh = 0; refresh < 3; refresh++) {
    const result = await h.view.render(h.request, h.context);
    assert.equal(result.badge, "此计算机");
    assert.deepEqual(result.children, [
      {
        type: "toggle",
        label: "新建工作树",
        checked: false,
        disabled: true,
        action: "toggle",
        icon: "worktree",
      },
    ]);
  }
  assert.equal(branchReads, 0);
  await assert.rejects(
    h.view.act!({ id: "toggle", value: "true" }, h.context, h.request),
    /本地 Git 项目/,
  );
  assert.equal((await h.settings.read("project")).enabled, false);
  const { workspacePath: _, ...withoutDirectory } = h.context;
  assert.equal(
    (await h.view.render(h.request, withoutDirectory)).badge,
    "此计算机",
  );
});

test("Git projects read the current branch only when enabled or choosing a branch", async (t) => {
  const h = await fixture(t);
  const git = simpleGit(h.root);
  await git.init(["-b", "main"]);
  await git.addConfig("user.name", "Environment test");
  await git.addConfig("user.email", "test@example.invalid");
  await writeFile(join(h.root, "file.txt"), "fixture\n");
  await git.add("file.txt");
  await git.commit("fixture");
  await git.branch(["alternative"]);
  let branchReads = 0;
  const readBranch = h.manager.currentBranch.bind(h.manager);
  h.manager.currentBranch = async (...args) => {
    branchReads++;
    return readBranch(...args);
  };
  const initial = await h.view.render(h.request, h.context);
  assert.equal(branchReads, 0);
  assert.equal(
    initial.children[0]?.type === "toggle" && initial.children[0].disabled,
    false,
  );
  await h.view.act!({ id: "branches" }, h.context, h.request);
  const branches = await h.view.render(h.request, h.context);
  assert.equal(branchReads, 1);
  const choices = branches.children[0];
  assert.equal(choices?.type, "choice-list");
  if (choices?.type !== "choice-list")
    throw new Error("Missing branch choices");
  assert.ok(
    choices.groups
      .flatMap((group) => group.options)
      .some((item) => item.value === "alternative"),
  );
  await h.view.act!(
    { id: "select-branch", value: "alternative" },
    h.context,
    h.request,
  );
  await h.view.act!({ id: "toggle", value: "true" }, h.context, h.request);
  assert.equal(
    (await h.view.render(h.request, h.context)).badge,
    "新建工作树 · alternative",
  );
  assert.equal(branchReads, 1);
});

test("repository detection preserves cancellation and real Git failures", async (t) => {
  const h = await fixture(t);
  h.manager.git = async () => {
    throw new Error("Git executable unavailable");
  };
  await assert.rejects(
    h.view.render(h.request, h.context),
    /executable unavailable/,
  );
  const real = new WorktreeManager(
    join(h.root, "other"),
    join(h.root, "trees"),
  );
  await assert.rejects(real.isRepository(h.root, AbortSignal.abort()));
});

test("an SSH workspace skips the local Git probe and ignores saved worktree settings", async (t) => {
  const h = await fixture(t);
  const context = {
    ...h.context,
    workspacePath: "ssh://linux/home/qa/Project%20One",
  };
  const unexpected = async () => {
    assert.fail("An SSH draft must not read local Git or worktree settings");
  };
  h.manager.isRepository = unexpected;
  h.manager.currentBranch = unexpected;
  h.manager.listBranches = unexpected;
  h.settings.read = unexpected;
  h.settings.update = unexpected;

  const view = await h.view.render(h.request, context);
  assert.equal(view.title, "Execution environment");
  assert.deepEqual(view.children, [
    {
      type: "text",
      tone: "muted",
      text: "Creating a worktree here is unavailable for SSH projects.",
    },
  ]);
  for (const [id, value] of [
    ["toggle", "true"],
    ["branches"],
    ["select-branch", "HEAD"],
  ]) {
    await assert.rejects(
      h.view.act!({ id: id!, ...(value ? { value } : {}) }, context, h.request),
      /local Git project/,
    );
  }
  await assert.rejects(
    h.manager.git(context.workspacePath, ["status"]),
    /local Git project/,
  );
});
