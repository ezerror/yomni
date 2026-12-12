import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  PluginContext,
  PluginUiRenderer,
  ToolContext,
} from "@yomni/contracts";
import { conversationRecordsClient } from "@yomni/plugin-sdk/conversation-records";
import { WorktreesClient } from "@yomni/plugin-sdk/worktrees";
import {
  ConversationFoldersClient,
  WorkspaceResourceClient,
} from "@yomni/plugin-sdk/workspace-resources";
import { gitRunner } from "./git";

export const groupPanel = "yomni.project-actions.worktree-group";
export const groupCommand = "yomni.project-actions.create-worktree-group";
const permissions = [
  "yomni.worktrees.manage",
  "yomni.app-workspaces.write",
  "yomni.workspace-resources.manage",
  "yomni.workspace-resources.manage-folders",
  "yomni.workspace-resources.read-folders",
  "yomni.conversations.read",
  "yomni.conversations.write",
  "yomni.process.spawn",
  "yomni.fs.read",
  "yomni.fs.write",
  "yomni.storage.read",
  "yomni.storage.write",
];
type Repository = {
  id: string;
  name: string;
  kind: "git" | "plain" | "missing";
  path?: string;
};
type GroupInput = { id: string; branch?: string; repositories?: string[] };
interface Plan {
  id: string;
  child: string;
  branch: string;
  repositories: {
    id: string;
    name: string;
    resource: string;
    commit: string;
  }[];
  folders: { resource: string; name: string }[];
  ready: boolean;
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const isMissing = (error: unknown) =>
  (error as NodeJS.ErrnoException)?.code === "ENOENT";

export function worktreeGroups(host: PluginContext) {
  const pending = new Map<string, Promise<string>>();
  const dir = (context: ToolContext) =>
    join(
      host.storagePath,
      "worktree-groups",
      createHash("sha256")
        .update(JSON.stringify([context.projectId, context.sessionId]))
        .digest("hex"),
    );
  const service = (name: string) => {
    const value = host.services?.[name];
    if (!value)
      throw new Error(
        "Enable the workspace, worktree and conversation providers.",
      );
    return value;
  };
  const catalog = async (context: ToolContext) => {
    const client = host.command?.(context);
    if (!client || !context.projectId || !context.sessionId)
      throw new Error("Open a local project conversation.");
    const { items } = (await client.execute(
      "yomni.git.project.repositories",
      {},
    )) as { items: Repository[] };
    return { client, items };
  };
  async function save(file: string, plan: Plan) {
    const temp = file + "." + randomUUID();
    await writeFile(temp, JSON.stringify(plan), { flag: "wx" });
    await rename(temp, file);
  }
  async function prepare(
    input: GroupInput,
    context: ToolContext,
  ): Promise<Plan> {
    const branch = input.branch?.trim(),
      chosen = new Set(input.repositories);
    if (
      !branch ||
      branch.startsWith("-") ||
      branch.length > 150 ||
      chosen.size < 2
    )
      throw new Error(
        "Choose at least two repositories and a new branch name.",
      );
    const { client, items } = await catalog(context);
    const chosenItems = items.filter(
      (item) => item.kind === "git" && chosen.has(item.id),
    );
    if (chosenItems.length !== chosen.size)
      throw new Error("Refresh the list of repositories.");
    const resources = new WorkspaceResourceClient(
      service("comparisonResources"),
    );
    const repositories: Plan["repositories"] = [];
    const seen = new Set<string>();
    for (const item of chosenItems) {
      const { path } = (await client.execute("yomni.git.project.repositories", {
        repositoryId: item.id,
      })) as { path: string };
      const git = gitRunner(client, path, context.signal);
      if (
        (await git(["check-ref-format", "--branch", branch])).trim() !== branch
      )
        throw new Error("Choose a literal branch name.");
      const commit = (
        await git(["rev-parse", "--verify", "HEAD^{commit}"])
      ).trim();
      const identity = (
        await git(["rev-parse", "--path-format=absolute", "--git-common-dir"])
      ).trim();
      if (
        seen.has(identity) ||
        (await git(["branch", "--list", branch])).trim()
      )
        throw new Error(
          "Select distinct repositories and a branch name available in all of them.",
        );
      seen.add(identity);
      const resource = await resources.register({ path }, context);
      repositories.push({
        id: item.id,
        name: item.name,
        resource: resource.id,
        commit,
      });
    }
    const folders = items
      .filter((item) => item.kind === "plain" && item.id.startsWith("folder:"))
      .map((item) => ({ resource: item.id.slice(7), name: item.name }));
    return {
      id: input.id,
      branch,
      child: randomUUID(),
      repositories,
      folders,
      ready: false,
    };
  }
  async function execute(
    file: string,
    input: GroupInput,
    context: ToolContext,
  ) {
    const folder = dir(context);
    await mkdir(folder, { recursive: true });
    let plan: Plan;
    try {
      plan = JSON.parse(await readFile(file, "utf8")) as Plan;
    } catch (error) {
      if (!isMissing(error)) throw error;
      plan = await prepare(input, context);
      await save(file, plan);
    }
    if (plan.ready) return plan.child;
    const trees = new WorktreesClient(service("groupWorktrees"), context);
    const folders = new ConversationFoldersClient(
      service("conversationFolders"),
    );
    const bindings = service("groupBindings");
    const records = conversationRecordsClient({
      query: service("comparisonRecords"),
      write: service("comparisonRecordChanges"),
    });
    const allocated = [];
    for (const repo of plan.repositories) {
      let tree = await trees.allocate({
        repositoryResource: repo.resource,
        key: plan.child + "/" + repo.resource,
        checkout: "detached",
        baseCommit: repo.commit,
        includeLocalChanges: false,
      });
      if (tree.branch !== plan.branch)
        tree = await trees.createBranch(tree.id, plan.branch);
      allocated.push({
        resourceId: tree.resourceId,
        path: tree.path,
        name: repo.name,
      });
    }
    const child = {
      projectId: context.projectId,
      sessionId: plan.child,
      signal: context.signal,
    };
    const existing = await records.get({ id: plan.child }, child);
    if (!existing)
      await records.create(
        { id: plan.child, projectId: context.projectId, title: plan.branch },
        child,
      );
    const [primary, ...related] = allocated;
    if (!primary)
      throw new Error("Choose repositories before opening this conversation.");
    await bindings.call(
      "bind",
      {
        projectId: context.projectId,
        sessionId: plan.child,
        resource: { resourceId: primary.resourceId, path: primary.path },
      },
      child,
    );
    for (const other of related)
      await folders.add(other.resourceId, child, other.name);
    for (const plain of plan.folders)
      await folders.add(plain.resource, child, plain.name);
    await save(file, { ...plan, ready: true });
    host.invalidateUi?.(context.sessionId);
    return plan.child;
  }
  const launch = (input: GroupInput, context: ToolContext) => {
    if (!context.projectId || !context.sessionId || !uuid.test(input.id))
      throw new Error("Choose a project conversation.");
    const file = join(dir(context), input.id + ".json");
    const current = pending.get(file);
    if (current) return current;
    const work = execute(file, input, context).finally(() =>
      pending.delete(file),
    );
    pending.set(file, work);
    return work;
  };
  const renderer: PluginUiRenderer = {
    id: groupPanel,
    scope: "conversation",
    restoreVersion: 1,
    frontend: "worktree-group",
    requiredPermissions: permissions,
    commands: [groupCommand],
    commandLimits: { timeoutMs: 300000 },
    async render(request, context) {
      const { items } = await catalog(context);
      const directory = dir(context);
      const files = await readdir(directory).catch((error) => {
        if (isMissing(error)) return [];
        throw error;
      });
      const groups = await Promise.all(
        files
          .filter((f) => f.endsWith(".json"))
          .map(async (file) => {
            const plan = JSON.parse(
              await readFile(join(directory, file), "utf8"),
            ) as Plan;
            return {
              id: plan.id,
              branch: plan.branch,
              ready: plan.ready,
              names: plan.repositories.map((repo) => repo.name),
            };
          }),
      );
      return {
        title: request.locale.startsWith("zh")
          ? "多仓工作树"
          : "Multi-repository worktrees",
        children: [],
        data: {
          repositories: items
            .filter((item) => item.kind === "git")
            .map(({ id, name }) => ({ id, name })),
          groups,
        },
      };
    },
  };
  return { renderer, launch };
}
