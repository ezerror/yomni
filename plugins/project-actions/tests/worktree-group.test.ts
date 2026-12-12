import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type {
  PluginContext,
  ServiceHandle,
  ToolContext,
} from "@yomni/contracts";
import { worktreeGroups } from "../src/worktree-group";

test("retry across activation reuses allocated trees, the captured commits and one child chat", async () => {
  const storagePath = await mkdtemp(join(tmpdir(), "worktree-group-retry-"));
  const scope = {
    projectId: "project",
    sessionId: randomUUID(),
    workspacePath: "project",
    signal: new AbortController().signal,
  } as ToolContext;
  const repositories = ["api", "web"].map((name) => ({
    id: "dir:" + name,
    kind: "git",
    name,
    path: name,
  }));
  let stdout = "",
    generation = "a",
    fail = true;
  const treeRecords = new Map<
    string,
    { id: string; path: string; resourceId: string; branch?: string }
  >();
  const commits: string[] = [],
    children: string[] = [],
    folders: string[] = [];
  const handle = (call: (method: string, input: any, scope?: any) => unknown) =>
    ({
      call: async (...args: Parameters<typeof call>) => call(...args),
    }) as ServiceHandle;
  const host = {
    storagePath,
    command: () => ({
      async execute(id: string, input: any) {
        if (id === "yomni.git.project.repositories")
          return input.repositoryId
            ? repositories.find((item) => item.id === input.repositoryId)
            : {
                items: [
                  ...repositories,
                  { id: "folder:notes", kind: "plain", name: "Notes" },
                ],
              };
        if (id === "yomni.process.start") {
          const args = input.args as string[];
          stdout = args.includes("HEAD^{commit}")
            ? generation.repeat(40)
            : args.includes("--git-common-dir")
              ? input.cwd + "/.git"
              : args.includes("check-ref-format")
                ? "feature/group"
                : "";
          return { processId: "git" };
        }
        if (id === "yomni.process.read")
          return {
            status: "exited",
            nextCursor: 1,
            chunks: [{ stream: "stdout", data: stdout }],
            exit: { code: 0 },
          };
        if (id === "yomni.process.release") return {};
        throw new Error(id);
      },
    }),
    services: {
      comparisonResources: handle((_method, input) => ({ id: input.path })),
      groupWorktrees: handle((method, input) => {
        if (method === "createBranch") {
          const tree = treeRecords.get(input.id)!;
          assert.equal(tree.branch, undefined);
          tree.branch = input.name;
          return tree;
        }
        assert.equal(method, "allocate");
        commits.push(input.baseCommit);
        if (input.repositoryResource === "web" && fail)
          throw new Error("Disk unavailable");
        if (!treeRecords.has(input.key))
          treeRecords.set(input.key, {
            id: input.key,
            path: input.repositoryResource + "/tree",
            resourceId: input.repositoryResource + "-tree",
          });
        return treeRecords.get(input.key);
      }),
      comparisonRecords: handle((_method, input) =>
        children.includes(input.id) ? { id: input.id } : null,
      ),
      comparisonRecordChanges: handle((_method, input) => {
        children.push(input.id);
        return { id: input.id };
      }),
      groupBindings: handle((_method, input, child) => {
        assert.equal(input.resource.path, "api/tree");
        assert.ok(children.includes(child.sessionId));
        assert.notEqual(child.sessionId, scope.sessionId);
      }),
      conversationFolders: handle((_method, input, child) => {
        assert.ok(children.includes(child.sessionId));
        folders.push(input.resourceId);
      }),
    },
  } as unknown as PluginContext;
  const id = randomUUID();
  await assert.rejects(
    worktreeGroups(host).launch(
      {
        id,
        branch: "feature/group",
        repositories: repositories.map((item) => item.id),
      },
      scope,
    ),
    /Disk unavailable/,
  );
  assert.equal(treeRecords.size, 1);
  assert.deepEqual(children, []);
  generation = "b";
  fail = false;
  const restarted = worktreeGroups(host);
  const [first, second] = await Promise.all([
    restarted.launch({ id }, scope),
    restarted.launch({ id }, scope),
  ]);
  assert.equal(first, second);
  assert.deepEqual(children, [first]);
  assert.equal(await worktreeGroups(host).launch({ id }, scope), first);
  assert.equal(treeRecords.size, 2);
  assert.deepEqual(folders, ["web-tree", "notes"]);
  assert.deepEqual(new Set(commits), new Set(["a".repeat(40)]));
});
