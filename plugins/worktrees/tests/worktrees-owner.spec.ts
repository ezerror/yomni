import { afterEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
  type PluginSource,
} from "@yomni/plugin-host";
import type {
  PluginModule,
  PluginContext,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import type { WorkspaceRemovalReservation } from "@yomni/contracts/workspace-resources";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { WorktreesClient } from "@yomni/plugin-sdk/worktrees";

const exec = promisify(execFile),
  require = createRequire(import.meta.url),
  plugins = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function git(root: string, ...args: string[]) {
  return (
    await exec("git", ["-C", root, ...args], {
      windowsHide: true,
      timeout: 10000,
    })
  ).stdout.trim();
}
async function built(name: string): Promise<PluginSource> {
  const root = join(plugins, name),
    pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")),
    manifest = JSON.parse(
      await readFile(join(root, "yomni-manifest.json"), "utf8"),
    );
  return {
    manifest: parsePluginPackage(pkg, manifest).manifest,
    load: async () => {
      const path = require.resolve(join(root, "dist/index.cjs"));
      delete require.cache[path];
      return require(path) as PluginModule;
    },
  };
}
async function fixture(
  options: { root?: string; lostRegister?: boolean; lostFinish?: boolean } = {},
) {
  const root =
      options.root ?? (await mkdtemp(join(tmpdir(), "yomni-worktrees-owner-"))),
    selected = new Set<string>(),
    runtime = new PluginRuntime(
      [],
      (id) => selected.has(id),
      async (id) => join(root, id),
    );
  cleanup.push(async () => {
    await runtime.close();
    if (options.root) return;
    const rel = relative(tmpdir(), root);
    if (!rel || rel.startsWith("..") || isAbsolute(rel))
      throw new Error("Unsafe Git fixture cleanup path");
    await rm(root, { recursive: true, force: true });
  });
  let lostRegister = !!options.lostRegister,
    lostFinish = !!options.lostFinish;
  for (const name of ["workspaces", "worktrees"]) {
    const source = await built(name);
    if (name === "workspaces" && (lostRegister || lostFinish)) {
      const load = source.load;
      source.load = async () => {
        const module = await load();
        return {
          activate: async (host) => {
            const contribution = await module.activate(host);
            if (!contribution?.services)
              throw new Error("Missing real workspace services");
            const services = { ...contribution.services },
              resources = services["yomni.workspace-resources.resources"]!,
              removals = services["yomni.workspace-resources.removals"]!;
            services["yomni.workspace-resources.resources"] = {
              ...resources,
              methods: {
                ...resources.methods,
                register: {
                  ...resources.methods.register!,
                  call: async (input, context) => {
                    const result = await resources.methods.register!.call(
                      input,
                      context,
                    );
                    if (
                      lostRegister &&
                      (input as { path: string }).path.includes("yomni.worktrees")
                    ) {
                      lostRegister = false;
                      throw new Error(
                        "Register response lost after its durable commit",
                      );
                    }
                    return result;
                  },
                },
              },
            };
            services["yomni.workspace-resources.removals"] = {
              ...removals,
              methods: {
                ...removals.methods,
                reserveRemoval: {
                  ...removals.methods.reserveRemoval!,
                  call: async (input, context) => {
                    const reservation =
                      (await removals.methods.reserveRemoval!.call(
                        input,
                        context,
                      )) as WorkspaceRemovalReservation;
                    return {
                      ...reservation,
                      finish: async () => {
                        await reservation.finish();
                        if (lostFinish) {
                          lostFinish = false;
                          throw new Error(
                            "Removal response lost after its durable commit",
                          );
                        }
                      },
                    };
                  },
                },
              },
            };
            return { ...contribution, services };
          },
        };
      };
    }
    runtime.add(source);
    selected.add(source.manifest.id);
  }
  const clients = new Map<
    string,
    {
      client: WorktreesClient;
      resources: WorkspaceResourceClient;
      host: PluginContext;
      handles: Readonly<Record<string, ServiceHandle>>;
    }
  >();
  for (const id of ["test.one", "test.two"]) {
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        declarations: {},
        permissions: [
          "yomni.worktrees.read",
          "yomni.worktrees.manage",
          "yomni.workspace-resources.manage",
          "yomni.workspace-resources.use",
          "yomni.fs.read",
          "yomni.fs.write",
          "yomni.process.spawn",
        ],
        consumes: {
          worktrees: {
            contract: "yomni.worktrees.resources",
            apiVersion: 1,
            autoBind: true,
          },
          resources: {
            contract: "yomni.workspaces.resources",
            apiVersion: 1,
            autoBind: true,
          },
          leases: {
            contract: "yomni.workspaces.leases",
            apiVersion: 1,
            transport: "reference",
            autoBind: true,
          },
        },
      }),
      load: async () => ({
        activate: async (host) => {
          const handles = host.services!;
          clients.set(id, {
            client: new WorktreesClient(handles.worktrees!),
            resources: new WorkspaceResourceClient(
              handles.resources!,
              handles.leases!,
            ),
            host,
            handles,
          });
        },
      }),
    });
    selected.add(id);
  }
  await runtime.reconcile(selected);
  expect(
    runtime
      .list()
      .filter((entry) => entry.state !== "active")
      .map((entry) => [entry.manifest.id, entry.error]),
  ).toEqual([]);
  const one = clients.get("test.one")!,
    two = clients.get("test.two")!,
    repository = join(root, "repository");
  if (!options.root) {
    await mkdir(repository);
    await git(repository, "init", "-b", "main");
    await git(repository, "config", "user.email", "test@example.invalid");
    await git(repository, "config", "user.name", "Worktree fixture");
    await writeFile(join(repository, "file.txt"), "initial\n");
    await writeFile(join(repository, ".gitignore"), "ignored.tmp\n");
    await git(repository, "add", ".");
    await git(repository, "commit", "-m", "initial");
  }
  const resource = await one.resources.register({ path: repository });
  return { root, runtime, selected, one, two, repository, resource };
}

it("allocates once for concurrent owner keys, registers the real directory and rejects forged ownership", async () => {
  const h = await fixture(),
    input = {
      repositoryResource: h.resource.id,
      key: "opaque-key",
      checkout: "branch" as const,
    };
  const [first, second] = await Promise.all([
    h.one.client.allocate(input),
    h.one.client.allocate(input),
  ]);
  expect(second).toEqual(first);
  expect((await h.one.resources.resolve(first.resourceId)).path).toBe(
    first.path,
  );
  expect(await git(first.path, "branch", "--show-current")).toBe(first.branch);
  expect(await h.two.client.get(first.id)).toBeNull();
  await expect(h.two.client.archive(first.id)).rejects.toThrow(/owned/);
  await expect(
    h.one.handles.worktrees!.call("allocate", { ...input, owner: "test.two" }),
  ).rejects.toThrow();
  expect((await h.one.client.inspect(first.id)).dirty).toBe(false);
});

it("preserves staged, unstaged and untracked source bytes when requested and refuses dirty release", async () => {
  const h = await fixture();
  await writeFile(join(h.repository, "file.txt"), "staged\n");
  await git(h.repository, "add", "file.txt");
  await writeFile(join(h.repository, "file.txt"), "working 中文\n");
  await writeFile(join(h.repository, "new.txt"), "untracked\n");
  const worktree = await h.one.client.allocate({
    repositoryResource: h.resource.id,
    key: "local-changes",
    checkout: "branch",
    baseBranch: "main",
    includeLocalChanges: true,
  });
  expect(await readFile(join(worktree.path, "file.txt"), "utf8")).toBe(
    "working 中文\n",
  );
  expect(await readFile(join(worktree.path, "new.txt"), "utf8")).toBe(
    "untracked\n",
  );
  expect(await git(worktree.path, "diff", "--cached")).toBe(
    await git(h.repository, "diff", "--cached"),
  );
  await expect(h.one.client.archive(worktree.id)).rejects.toThrow(
    /local or ignored/,
  );
  expect((await h.one.client.get(worktree.id))?.released).toBeUndefined();
  expect((await stat(worktree.path)).isDirectory()).toBe(true);
});

it("honors real resource leases for archive and branch changes, then retains the branch on successful release", async () => {
  const h = await fixture(),
    worktree = await h.one.client.allocate({
      repositoryResource: h.resource.id,
      key: "leased",
      checkout: "branch",
    });
  const lease = await h.two.resources.acquire(worktree.resourceId);
  try {
    await expect(h.one.client.archive(worktree.id)).rejects.toThrow(/in use/);
    await expect(
      h.one.client.createBranch(worktree.id, "safe-branch"),
    ).rejects.toThrow(/in use/);
  } finally {
    lease.release();
  }
  const branch = await h.one.client.createBranch(worktree.id, "safe-branch");
  expect(branch.branch).toBe("safe-branch");
  expect(await h.one.client.archive(worktree.id)).toEqual({
    branch: "safe-branch",
  });
  expect(await git(h.repository, "branch", "--list", "safe-branch")).toContain(
    "safe-branch",
  );
  await expect(h.one.resources.resolve(worktree.resourceId)).rejects.toThrow();
  expect((await h.one.client.get(worktree.id))?.released).toBe(true);
  await expect(
    h.one.client.allocate({
      repositoryResource: h.resource.id,
      key: "leased",
      checkout: "branch",
    }),
  ).rejects.toThrow(/released/);
});

it("refuses ignored files and unretained detached commits before archiving", async () => {
  const h = await fixture(),
    worktree = await h.one.client.allocate({
      repositoryResource: h.resource.id,
      key: "detached",
      checkout: "detached",
    });
  await writeFile(join(worktree.path, "ignored.tmp"), "preserve");
  await expect(h.one.client.archive(worktree.id)).rejects.toThrow(/ignored/);
  await unlink(join(worktree.path, "ignored.tmp"));
  await writeFile(join(worktree.path, "file.txt"), "detached commit\n");
  await git(worktree.path, "add", "file.txt");
  await git(worktree.path, "commit", "-m", "retained only when branched");
  await expect(h.one.client.archive(worktree.id)).rejects.toThrow(
    /Detached commits/,
  );
  await h.one.client.createBranch(worktree.id, "retained-detached");
  await expect(h.one.client.archive(worktree.id)).resolves.toEqual({
    branch: "retained-detached",
  });
});

it("recovers an allocation whose real workspace registration committed before its response was lost", async () => {
  const h = await fixture({ lostRegister: true }),
    input = {
      repositoryResource: h.resource.id,
      key: "lost-register",
      checkout: "branch" as const,
    };
  await expect(h.one.client.allocate(input)).rejects.toThrow(/response lost/);
  const worktree = await h.one.client.allocate(input);
  expect((await h.one.resources.resolve(worktree.resourceId)).path).toBe(
    worktree.path,
  );
  expect((await h.one.client.inspect(worktree.id)).dirty).toBe(false);
});

it("recovers a release whose real resource unregistration committed before its response was lost", async () => {
  const h = await fixture({ lostFinish: true }),
    worktree = await h.one.client.allocate({
      repositoryResource: h.resource.id,
      key: "lost-archive",
      checkout: "branch",
    });
  await expect(h.one.client.archive(worktree.id)).rejects.toThrow(
    /response lost/,
  );
  await expect(h.one.resources.resolve(worktree.resourceId)).rejects.toThrow();
  expect(await h.one.client.archive(worktree.id)).toEqual({
    branch: worktree.branch,
  });
  expect((await h.one.client.get(worktree.id))?.released).toBe(true);
});

it("retains the independent catalog across restarts and rejects readonly or narrowed native mutation", async () => {
  const h = await fixture(),
    worktree = await h.one.client.allocate({
      repositoryResource: h.resource.id,
      key: "restart",
      checkout: "branch",
    });
  await expect(
    h.one.host.withCallPolicy!({ readOnly: true }, () =>
      h.one.client.createBranch(worktree.id, "nope"),
    ),
  ).rejects.toThrow(/authorized/);
  await expect(
    h.one.host.withCallPolicy!(
      { permissionBudget: ["yomni.worktrees.manage"] },
      () => h.one.client.archive(worktree.id),
    ),
  ).rejects.toThrow(/authorized/);
  await h.runtime.close();
  const reopened = await fixture({ root: h.root });
  expect(await reopened.one.client.get(worktree.id)).toEqual(worktree);
  expect((await reopened.one.client.inspect(worktree.id)).head).toBe(
    worktree.baseCommit,
  );
});
