import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simpleGit } from "simple-git";

const root = await mkdtemp(join(tmpdir(), "pal-worktrees-plugin-"));
try {
  const repo = join(root, "repo");
  await mkdir(repo);
  await simpleGit(repo).init();
  const { activate } = createRequire(import.meta.url)(
    join(process.cwd(), "dist/index.cjs"),
  );
  const controller = new AbortController();
  const context = {
    workspacePath: repo,
    projectId: "fixture",
    sessionId: "session",
    signal: controller.signal,
  };
  const contribution = await activate({
    storagePath: join(root, "state"),
    userDataPath: join(root, "profile"),
    signal: controller.signal,
    services: { workspaceBindings: { call: async () => ({ usage: [] }) } },
    config: { read: async () => ({ values: { workers: "1" } }) },
  });
  assert.equal(contribution.tools.length, 5);
  assert.equal(
    contribution.commands.filter((command) => command.visibility === "public")
      .length,
    5,
  );
  assert.deepEqual(contribution.slotContributions[0].commands, [
    "pal.worktrees.project.load",
    "pal.worktrees.project.select",
  ]);
  const selectWorkspace = contribution.commands.find(
    (command) => command.id === "pal.worktrees.project.select",
  );
  const loadWorkspace = contribution.commands.find(
    (command) => command.id === "pal.worktrees.project.load",
  );
  assert.equal(selectWorkspace.visibility, "private");
  await selectWorkspace.run({ id: "new" }, { context });
  assert.equal(
    (await loadWorkspace.run({}, { context })).settings.enabled,
    true,
  );
  assert.deepEqual(
    contribution.ui.map((item) => item.id),
    ["pal.worktrees.environment"],
  );
  const environment = contribution.ui[0];
  assert.equal((await environment.render({}, context)).title, "配置本地环境");
  await environment.act({ id: "toggle", value: "true" }, context);
  assert.ok(await contribution.composer[0].workspacePreparation.plan(context));
  const list = await contribution.tools
    .find((tool) => tool.definition.id === "worktrees_list")
    .execute({}, context);
  assert.equal(list.entries.length, 1);
  controller.abort();
} finally {
  await rm(root, { recursive: true, force: true });
}
