import { afterEach, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRegistry } from "../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../packages/plugin-host/src/permission-registry";
import type { PluginRuntime } from "../packages/plugin-host/src/runtime";
import { FileCommandService } from "../apps/desktop/src/main/plugins/files/file-command-service";
import { installRemoteWorkspaceTransport } from "../packages/plugin-sdk/src/workspace-transport";
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "modera-fs-commands-"));
  directories.push(root);
  const a = join(root, "a"),
    b = join(root, "b");
  await mkdir(a);
  await mkdir(b);
  await writeFile(join(a, "same.txt"), "A");
  await writeFile(join(b, "same.txt"), "B");
  const enabled = new Set(["example.a", "example.b"]);
  const scope = new AbortController();
  const commands = new CommandRegistry(
    (owner) => enabled.has(owner),
    () => ["fs.read", "fs.write"],
  );
  let fingerprint = "v1";
  const service = new FileCommandService(
    join(root, "grants.json"),
    () => fingerprint,
  );
  await service.initialize();
  service.register({
    commands,
    permissions: new PermissionRegistry(),
  } as PluginRuntime);
  const call = (owner: string, id: string, input: unknown, workspace = a) =>
    commands.executeBound(
      owner,
      id,
      input,
      {
        projectId: "project",
        sessionId: "session",
        runId: "ui",
        workspacePath: workspace,
        signal: scope.signal,
      },
      { id: "panel", locale: "en", sessionId: "session" },
      [id],
    );
  return {
    root,
    a,
    b,
    commands,
    service,
    call,
    enabled,
    scope,
    changeFingerprint: () => {
      fingerprint = "v2";
    },
  };
}
it("reads relative or absolute project paths, denies an unapproved outside path", async () => {
  const f = await fixture();
  expect(
    ((await f.call("example.a", "fs.read", { path: "same.txt" })) as any)
      .content,
  ).toBe("A");
  expect(
    (
      (await f.call("example.a", "fs.read", {
        path: join(f.a, "same.txt"),
      })) as any
    ).content,
  ).toBe("A");
  await expect(
    f.call("example.a", "fs.read", { path: join(f.b, "same.txt") }),
  ).rejects.toThrow("PermissionDenied");
});
it("extra directory read grants persist, do not grant writes, and revoke immediately", async () => {
  const f = await fixture();
  await f.service.add("example.a", "project", f.b, false);
  expect(
    (
      (await f.call("example.a", "fs.read", {
        path: join(f.b, "same.txt"),
      })) as any
    ).content,
  ).toBe("B");
  await expect(
    f.call("example.a", "fs.write", {
      operation: "create",
      path: join(f.b, "new.txt"),
    }),
  ).rejects.toThrow("PermissionDenied");
  await expect(
    f.call("example.b", "fs.read", { path: join(f.b, "same.txt") }),
  ).rejects.toThrow("PermissionDenied");
  const again = new FileCommandService(join(f.root, "grants.json"), () => "v1");
  await again.initialize();
  expect(again.list("example.a", "project")).toHaveLength(1);
  await f.service.remove(
    "example.a",
    f.service.list("example.a", "project")[0]!.id,
  );
  await expect(
    f.call("example.a", "fs.read", { path: join(f.b, "same.txt") }),
  ).rejects.toThrow("PermissionDenied");
});
it("write grants enforce versions, persist writes, and do not survive a manifest change", async () => {
  const f = await fixture();
  await f.service.add("example.a", "project", f.b, true);
  const path = join(f.b, "same.txt");
  const file = (await f.call("example.a", "fs.read", { path })) as any;
  await expect(
    f.call("example.a", "fs.write", {
      path,
      content: "changed",
      expectedVersion: "old",
    }),
  ).rejects.toThrow("修改");
  await f.call("example.a", "fs.write", {
    path,
    content: "changed",
    expectedVersion: file.version,
  });
  expect(await readFile(path, "utf8")).toBe("changed");
  f.changeFingerprint();
  await expect(f.call("example.a", "fs.read", { path })).rejects.toThrow(
    "PermissionDenied",
  );
});
it("cannot borrow a provider's wider file grant through a cross-plugin command", async () => {
  const f = await fixture();
  await f.service.add("example.b", "project", f.b, false);
  f.commands.register(
    "example.b",
    [
      {
        id: "example.b.read",
        title: "read",
        visibility: "public",
        requiredPermissions: ["fs.read"],
        inputSchema: { type: "object" },
        run: (input, execution) => execution.commands.execute("fs.read", input),
      },
    ],
    new AbortController().signal,
  );
  await expect(
    f.commands.executeBound(
      "example.a",
      "example.b.read",
      { path: join(f.b, "same.txt") },
      {
        projectId: "project",
        sessionId: "session",
        runId: "ui",
        workspacePath: f.a,
        signal: f.scope.signal,
      },
      { id: "panel", locale: "en", sessionId: "session" },
      ["example.b.read"],
    ),
  ).rejects.toThrow("PermissionDenied");
});
it("keeps concurrent projects separate and rejects a revoked caller even after re-enable", async () => {
  const f = await fixture();
  const [a, b] = await Promise.all([
    f.call("example.a", "fs.read", { path: "same.txt" }, f.a),
    f.call("example.a", "fs.read", { path: "same.txt" }, f.b),
  ]);
  expect([(a as any).content, (b as any).content]).toEqual(["A", "B"]);
  f.scope.abort();
  f.enabled.delete("example.a");
  f.enabled.add("example.a");
  await expect(
    f.call("example.a", "fs.read", { path: "same.txt" }),
  ).rejects.toThrow();
});
it("does not treat a remote root as permission to read local files or another connection", async () => {
  const f = await fixture();
  const stop = installRemoteWorkspaceTransport({
    file: async (operation, args) => {
      if (operation === "realpath") return args[0];
      throw new Error("Unexpected remote access");
    },
    spawn() {
      throw new Error("Unexpected process");
    },
    async pty() {
      throw new Error("Unexpected terminal");
    },
  });
  try {
    await expect(
      f.call(
        "example.a",
        "fs.read",
        { path: join(f.a, "same.txt") },
        "ssh://remote/",
      ),
    ).rejects.toThrow("PermissionDenied");
    await expect(
      f.call(
        "example.a",
        "fs.read",
        { path: "ssh://other/secret" },
        "ssh://remote/",
      ),
    ).rejects.toThrow("PermissionDenied");
  } finally {
    stop();
  }
});
it("checks real targets and real parents instead of granting a link's displayed prefix", async () => {
  const f = await fixture();
  await symlink(
    f.b,
    join(f.a, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await expect(
    f.call("example.a", "fs.read", { path: "linked/same.txt" }),
  ).rejects.toThrow("PermissionDenied");
  await expect(
    f.call("example.a", "fs.write", {
      operation: "create",
      path: "linked/new.txt",
    }),
  ).rejects.toThrow("PermissionDenied");
});

it("pages directory metadata through fs.read, checks grants and rejects old scope results", async () => {
  const f = await fixture();
  await mkdir(join(f.a, ".git"));
  await Promise.all(
    Array.from({ length: 201 }, (_, index) =>
      writeFile(join(f.a, `empty-${index}`), ""),
    ),
  );
  const first = (await f.call("example.a", "fs.read", {
    operation: "directory",
    path: ".",
    offset: 0,
  })) as any;
  expect(first.entries).toHaveLength(200);
  expect(first.nextOffset).toBe(200);
  const second = (await f.call("example.a", "fs.read", {
    operation: "directory",
    path: ".",
    offset: first.nextOffset,
  })) as any;
  expect([...first.entries, ...second.entries]).toHaveLength(202);
  expect(
    [...first.entries, ...second.entries].filter(
      (e) => e.size === 0 && e.kind === "file",
    ),
  ).toHaveLength(201);
  expect(first.entries.some((e: any) => e.name === ".git")).toBe(false);
  await expect(
    f.call("example.a", "fs.read", { operation: "directory", path: f.b }),
  ).rejects.toThrow("PermissionDenied");
  await expect(
    f.call("example.a", "fs.read", {
      operation: "directory",
      path: ".",
      offset: -1,
    }),
  ).rejects.toThrow();
  const pending = f.call("example.a", "fs.read", {
    operation: "directory",
    path: ".",
  });
  f.scope.abort(new Error("Project switched"));
  await expect(pending).rejects.toThrow();
});
