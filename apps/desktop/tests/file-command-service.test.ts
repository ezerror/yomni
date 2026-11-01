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
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../../../packages/plugin-host/src/permission-registry";
import type { PluginRuntime } from "../../../packages/plugin-host/src/runtime";
import { FileCommandService } from "../src/main/plugins/files/file-command-service";
import { ArtifactDirectories } from "../src/main/plugins/files/artifact-directories";
import type { ToolContext } from "@anypal/contracts";
import { installRemoteWorkspaceTransport } from "../../../packages/plugin-sdk/src/workspace-transport";
const directories: string[] = [];
const services: FileCommandService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) service.dispose();
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture(
  additionalRoots?: (context: ToolContext) => Promise<readonly string[]>,
) {
  const root = await mkdtemp(join(tmpdir(), "pal-fs-commands-"));
  directories.push(root);
  const a = join(root, "a"),
    b = join(root, "b");
  await mkdir(a);
  await mkdir(b);
  await writeFile(join(a, "same.txt"), "A");
  await writeFile(join(b, "same.txt"), "B");
  const enabled = new Set(["example.a", "example.b"]);
  const scope = new AbortController();
  const commandScope = new AbortController();
  const commands = new CommandRegistry(
    (owner) => enabled.has(owner),
    () => ["pal.fs.read", "pal.fs.write"],
  );
  let fingerprint = "v1";
  const service = new FileCommandService(
    join(root, "grants.json"),
    () => fingerprint,
    undefined,
    additionalRoots,
  );
  services.push(service);
  await service.initialize();
  service.register({
    commands,
    permissions: new PermissionRegistry(),
    lifetime: () => ({ signal: scope.signal }),
    executionSignal: () => scope.signal,
  } as unknown as PluginRuntime);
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
        signal: AbortSignal.any([scope.signal, commandScope.signal]),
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
    commandScope,
    changeFingerprint: () => {
      fingerprint = "v2";
    },
  };
}
it("grants only issued conversation source roots and revokes them with plugin lifetime", async () => {
  let artifacts: ArtifactDirectories;
  const f = await fixture((context) => artifacts.writableRoots(context));
  artifacts = new ArtifactDirectories(
    join(f.root, "plugin-storage"),
    async (context) =>
      ({
        id: "session",
        projectId: "project",
        title: "Test",
        createdAt: "2026-10-27T00:00:00Z",
        updatedAt: "now",
        messages: [],
      }) as never,
  );
  const context = {
    projectId: "project",
    sessionId: "session",
    runId: "ui",
    workspacePath: f.a,
    signal: f.scope.signal,
  };
  const lifetime = new AbortController();
  const directory = await artifacts.directory(
    "example.visual",
    context,
    lifetime.signal,
  );
  const commit = (path: string) =>
    f.call("example.a", "pal.fs.write", {
      operation: "commit",
      path,
      changes: [
        {
          path,
          expectedVersion: null,
          content: Buffer.from("<p>Test</p>").toString("base64"),
        },
      ],
    });
  const path = join(directory.writablePath, "run/scene.html");
  await commit(path);
  expect(await readFile(path, "utf8")).toBe("<p>Test</p>");
  await symlink(
    f.b,
    join(directory.writablePath, "redirect"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await expect(
    commit(join(directory.writablePath, "redirect/escape.html")),
  ).rejects.toThrow("PermissionDenied");
  const remoteLocalFile = join(directory.writablePath, "remote-session.html");
  await f.call(
    "example.a",
    "pal.fs.write",
    {
      operation: "commit",
      path: remoteLocalFile,
      changes: [{ path: remoteLocalFile, expectedVersion: null, content: "" }],
    },
    "ssh://offline/work/project",
  );
  await symlink(
    f.b,
    join(f.root, "plugin-storage/example.link"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await expect(
    artifacts.directory("example.link", context, lifetime.signal),
  ).rejects.toThrow("Unsafe artifact");
  await expect(
    commit(join(directory.path, "snapshots/scene.html")),
  ).rejects.toThrow("PermissionDenied");
  await expect(commit(join(f.root, "other/scene.html"))).rejects.toThrow(
    "PermissionDenied",
  );
  expect(
    await artifacts.writableRoots({ ...context, sessionId: "other" }),
  ).toEqual([]);
  await expect(
    artifacts.directory(
      "example.visual",
      { ...context, projectId: "other" },
      lifetime.signal,
    ),
  ).rejects.toThrow("Bound conversation");
  lifetime.abort();
  await expect(
    commit(join(directory.writablePath, "after-disable.html")),
  ).rejects.toThrow("PermissionDenied");
});
it("restores existing conversation sources after a host restart", async () => {
  let artifacts: ArtifactDirectories;
  const lifetime = new AbortController();
  const f = await fixture(async (context) => {
    await artifacts.restoreExisting(context, [
      { id: "example.visual", lifetime: lifetime.signal },
    ]);
    return artifacts.writableRoots(context);
  });
  const storage = join(f.root, "plugin-storage");
  const conversation = async (context: ToolContext) =>
    context.sessionId === "session" && context.projectId === "project"
      ? ({
          id: "session",
          projectId: "project",
          createdAt: "2026-10-27T00:00:00Z",
        } as never)
      : null;
  const context = {
    projectId: "project",
    sessionId: "session",
    runId: "run",
    workspacePath: f.a,
    signal: f.scope.signal,
  };
  artifacts = new ArtifactDirectories(storage, conversation);
  const directory = await artifacts.directory(
    "example.visual",
    context,
    lifetime.signal,
  );
  const path = join(directory.writablePath, "scene.html");
  await writeFile(path, "<p>Visualization</p>");

  artifacts = new ArtifactDirectories(storage, conversation);
  expect(
    ((await f.call("example.a", "pal.fs.read", { path })) as any).content,
  ).toBe("<p>Visualization</p>");
  await expect(
    artifacts.restoreExisting({ ...context, sessionId: "other" }, [
      { id: "example.visual", lifetime: lifetime.signal },
    ]),
  ).rejects.toThrow("Bound conversation");
  lifetime.abort();
  await expect(f.call("example.a", "pal.fs.read", { path })).rejects.toThrow(
    "PermissionDenied",
  );
});
it("commits binary changes and creates parents without changing encoding bytes", async () => {
  const f = await fixture();
  const snapshot = (await f.call("example.a", "pal.fs.read", {
    operation: "snapshot",
    path: "same.txt",
  })) as any;
  const bytes = Buffer.from([0xff, 0xfe, 0x2d, 0x4e]);
  await f.call("example.a", "pal.fs.write", {
    operation: "commit",
    path: "same.txt",
    changes: [
      {
        path: "same.txt",
        expectedVersion: snapshot.version,
        content: bytes.toString("base64"),
      },
      { path: "nested/deep/new.txt", expectedVersion: null, content: "" },
    ],
  });
  expect(await readFile(join(f.a, "same.txt"))).toEqual(bytes);
  expect(await readFile(join(f.a, "nested/deep/new.txt"), "utf8")).toBe("");
  await expect(
    f.call("example.a", "pal.fs.write", {
      operation: "commit",
      path: "same.txt",
      changes: [
        {
          path: "same.txt",
          expectedVersion: snapshot.version,
          content: "YQ==",
        },
      ],
    }),
  ).rejects.toThrow("changed since preview");
});
it("validates every target and read-only observation before publishing a batch", async () => {
  const f = await fixture();
  const snapshot = (await f.call("example.a", "pal.fs.read", {
    operation: "snapshot",
    path: "same.txt",
  })) as any;
  await f.service.add("example.a", "project", f.b, false);
  const source = (await f.call("example.a", "pal.fs.read", {
    operation: "snapshot",
    path: join(f.b, "same.txt"),
  })) as any;
  await writeFile(join(f.b, "same.txt"), "external");
  const changes = [
    { path: "same.txt", expectedVersion: snapshot.version, content: "YQ==" },
  ];
  await expect(
    f.call("example.a", "pal.fs.write", {
      operation: "commit",
      path: "same.txt",
      changes,
      observed: [
        { path: join(f.b, "same.txt"), expectedVersion: source.version },
      ],
    }),
  ).rejects.toThrow("changed since preview");
  await expect(
    f.call("example.a", "pal.fs.write", {
      operation: "commit",
      path: "same.txt",
      changes: [
        ...changes,
        {
          path: join(f.b, "same.txt"),
          expectedVersion: source.version,
          content: "YQ==",
        },
      ],
    }),
  ).rejects.toThrow("PermissionDenied");
  expect(await readFile(join(f.a, "same.txt"), "utf8")).toBe("A");
  await f.service.remove(
    "example.a",
    f.service.list("example.a", "project")[0]!.id,
  );
  await expect(
    f.call("example.a", "pal.fs.read", {
      operation: "snapshot",
      path: join(f.b, "missing/deep.txt"),
    }),
  ).rejects.toThrow("PermissionDenied");
});
it("does not publish a batch after cancellation and rejects malformed binary input", async () => {
  const f = await fixture();
  const input = {
    operation: "commit",
    path: "new.txt",
    changes: [{ path: "new.txt", expectedVersion: null, content: "invalid!" }],
  };
  await expect(f.call("example.a", "pal.fs.write", input)).rejects.toThrow();
  f.commandScope.abort(new Error("Cancelled"));
  await expect(
    f.call("example.a", "pal.fs.write", {
      ...input,
      changes: [{ path: "new.txt", expectedVersion: null, content: "YQ==" }],
    }),
  ).rejects.toThrow();
  await expect(readFile(join(f.a, "new.txt"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});
it("reads bounded chunks beyond the text limit and detects concurrent changes", async () => {
  const f = await fixture();
  const content = Buffer.alloc(11 * 1024 * 1024, "x");
  await writeFile(join(f.a, "large.txt"), content);
  const first = (await f.call("example.a", "pal.fs.read", {
    operation: "readChunk",
    path: "large.txt",
    length: 1024,
  })) as any;
  expect(Buffer.from(first.content, "base64")).toEqual(
    content.subarray(0, 1024),
  );
  expect(first).toMatchObject({
    nextOffset: 1024,
    eof: false,
    size: content.length,
  });
  const last = (await f.call("example.a", "pal.fs.read", {
    operation: "readChunk",
    path: "large.txt",
    offset: content.length - 2,
    expectedVersion: first.version,
  })) as any;
  expect(Buffer.from(last.content, "base64").length).toBe(2);
  expect(last.eof).toBe(true);
  await writeFile(join(f.a, "large.txt"), "changed");
  await expect(
    f.call("example.a", "pal.fs.read", {
      operation: "readChunk",
      path: "large.txt",
      expectedVersion: first.version,
    }),
  ).rejects.toThrow("File changed");
});
it("reads and saves complete text above the former 2 MiB ceiling", async () => {
  const f = await fixture();
  const content = "x".repeat(3 * 1024 * 1024);
  const file = (await f.call("example.a", "pal.fs.read", {
    path: "same.txt",
  })) as any;
  await f.call("example.a", "pal.fs.write", {
    path: "same.txt",
    content,
    expectedVersion: file.version,
  });
  expect(
    ((await f.call("example.a", "pal.fs.read", { path: "same.txt" })) as any)
      .content,
  ).toBe(content);
});
it("streams media ranges, HEAD and rejects invalid ranges and stale versions", async () => {
  const f = await fixture();
  const bytes = Buffer.alloc(512 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  await writeFile(join(f.a, "movie.mp4"), bytes);
  const file = (await f.call("example.a", "pal.fs.read", {
    operation: "preview",
    path: "movie.mp4",
  })) as any;
  expect(file).toMatchObject({ mimeType: "video/mp4", size: bytes.length });
  expect(file.url).not.toContain("movie.mp4");
  const head = await fetch(file.url, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-length")).toBe(String(bytes.length));
  expect(await head.text()).toBe("");
  const ranged = await fetch(file.url, {
    headers: { Range: "bytes=65530-196620" },
  });
  expect(ranged.status).toBe(206);
  expect(ranged.headers.get("content-range")).toBe(
    `bytes 65530-196620/${bytes.length}`,
  );
  expect(Buffer.from(await ranged.arrayBuffer())).toEqual(
    bytes.subarray(65530, 196621),
  );
  const suffix = await fetch(file.url, { headers: { Range: "bytes=-5" } });
  expect(Buffer.from(await suffix.arrayBuffer())).toEqual(bytes.subarray(-5));
  const full = await fetch(file.url);
  expect(Buffer.from(await full.arrayBuffer())).toEqual(bytes);
  for (const range of ["bytes=999999-", "bytes=0-1,5-6", "bytes=-0"])
    expect((await fetch(file.url, { headers: { Range: range } })).status).toBe(
      416,
    );
  await writeFile(join(f.a, "movie.mp4"), "changed");
  expect((await fetch(file.url)).status).toBe(403);
});
it("media URLs reauthorize each request and expire on scope/grant revocation", async () => {
  const f = await fixture();
  await writeFile(join(f.b, "music.mp3"), "audio");
  await f.service.add("example.a", "project", f.b, false);
  const open = () =>
    f.call("example.a", "pal.fs.read", {
      operation: "preview",
      path: join(f.b, "music.mp3"),
    }) as Promise<any>;
  const first = await open();
  f.changeFingerprint();
  expect((await fetch(first.url)).status).toBe(403);
  await f.service.add("example.a", "project", f.b, false);
  const second = await open();
  f.scope.abort();
  expect((await fetch(second.url)).status).toBe(404);
});
it("refuses active HTML and delivers SVG and office files as sandboxed attachments", async () => {
  const f = await fixture();
  await writeFile(join(f.a, "unsafe.html"), "<script>alert(1)</script>");
  await expect(
    f.call("example.a", "pal.fs.read", {
      operation: "preview",
      path: "unsafe.html",
    }),
  ).rejects.toThrow("no media preview");
  for (const extension of [
    "svg",
    "docx",
    "pptx",
    "xlsx",
    "xls",
    "xlsm",
    "xlsb",
    "ods",
    "csv",
    "tsv",
  ]) {
    await writeFile(join(f.a, `file.${extension}`), "content");
    const file = (await f.call("example.a", "pal.fs.read", {
      operation: "preview",
      path: `file.${extension}`,
    })) as any;
    const response = await fetch(file.url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe("attachment");
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe("content");
  }
});
it("keeps resource URLs alive after the UI command deadline, then revokes with the plugin scope", async () => {
  const f = await fixture();
  await writeFile(join(f.a, "movie.mp4"), "media");
  const file = (await f.call("example.a", "pal.fs.read", {
    operation: "preview",
    path: "movie.mp4",
  })) as any;
  f.commandScope.abort(new Error("UI deadline"));
  const response = await fetch(file.url);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("media");
  f.scope.abort();
  expect((await fetch(file.url)).status).toBe(404);
});
it("routes chunk and media reads through remote file handles and closes them", async () => {
  const f = await fixture();
  const bytes = Buffer.from("remote media bytes");
  let closed = 0;
  const info = { size: bytes.length, mtimeMs: 123, isFile: () => true };
  const stop = installRemoteWorkspaceTransport({
    async file(operation: string, args: any[]) {
      if (operation === "realpath") return args[0];
      if (operation === "stat") return info;
      if (operation === "open")
        return {
          stat: async () => info,
          close: async () => {
            closed++;
          },
          read: async (
            buffer: Buffer,
            offset: number,
            length: number,
            position: number,
          ) => {
            const count = bytes.copy(
              buffer,
              offset,
              position,
              position + Math.min(length, 3),
            );
            return { bytesRead: count, buffer };
          },
        };
      throw new Error(`Unexpected operation ${operation}`);
    },
    spawn() {
      throw new Error("Unexpected process");
    },
    async pty() {
      throw new Error("Unexpected terminal");
    },
  });
  try {
    const chunk = (await f.call(
      "example.a",
      "pal.fs.read",
      {
        operation: "readChunk",
        path: "ssh://remote/movie.mp4",
        offset: 2,
        length: 7,
      },
      "ssh://remote/",
    )) as any;
    expect(Buffer.from(chunk.content, "base64")).toEqual(bytes.subarray(2, 9));
    const media = (await f.call(
      "example.a",
      "pal.fs.read",
      {
        operation: "preview",
        path: "ssh://remote/movie.mp4",
      },
      "ssh://remote/",
    )) as any;
    const response = await fetch(media.url, {
      headers: { Range: "bytes=2-8" },
    });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(
      bytes.subarray(2, 9),
    );
    expect(closed).toBe(2);
  } finally {
    stop();
  }
});
it("reads relative or absolute project paths, denies an unapproved outside path", async () => {
  const f = await fixture();
  expect(
    ((await f.call("example.a", "pal.fs.read", { path: "same.txt" })) as any)
      .content,
  ).toBe("A");
  expect(
    (
      (await f.call("example.a", "pal.fs.read", {
        path: join(f.a, "same.txt"),
      })) as any
    ).content,
  ).toBe("A");
  await expect(
    f.call("example.a", "pal.fs.read", { path: join(f.b, "same.txt") }),
  ).rejects.toThrow("PermissionDenied");
});
it("extra directory read grants persist, do not grant writes, and revoke immediately", async () => {
  const f = await fixture();
  await f.service.add("example.a", "project", f.b, false);
  expect(
    (
      (await f.call("example.a", "pal.fs.read", {
        path: join(f.b, "same.txt"),
      })) as any
    ).content,
  ).toBe("B");
  await expect(
    f.call("example.a", "pal.fs.write", {
      operation: "create",
      path: join(f.b, "new.txt"),
    }),
  ).rejects.toThrow("PermissionDenied");
  await expect(
    f.call("example.b", "pal.fs.read", { path: join(f.b, "same.txt") }),
  ).rejects.toThrow("PermissionDenied");
  const again = new FileCommandService(join(f.root, "grants.json"), () => "v1");
  await again.initialize();
  expect(again.list("example.a", "project")).toHaveLength(1);
  await f.service.remove(
    "example.a",
    f.service.list("example.a", "project")[0]!.id,
  );
  await expect(
    f.call("example.a", "pal.fs.read", { path: join(f.b, "same.txt") }),
  ).rejects.toThrow("PermissionDenied");
});
it("write grants enforce versions, persist writes, and do not survive a manifest change", async () => {
  const f = await fixture();
  await f.service.add("example.a", "project", f.b, true);
  const path = join(f.b, "same.txt");
  const file = (await f.call("example.a", "pal.fs.read", { path })) as any;
  await expect(
    f.call("example.a", "pal.fs.write", {
      path,
      content: "changed",
      expectedVersion: "old",
    }),
  ).rejects.toThrow("修改");
  await f.call("example.a", "pal.fs.write", {
    path,
    content: "changed",
    expectedVersion: file.version,
  });
  expect(await readFile(path, "utf8")).toBe("changed");
  f.changeFingerprint();
  await expect(f.call("example.a", "pal.fs.read", { path })).rejects.toThrow(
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
        requiredPermissions: ["pal.fs.read"],
        inputSchema: { type: "object" },
        run: (input, execution) =>
          execution.command.execute("pal.fs.read", input),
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
    f.call("example.a", "pal.fs.read", { path: "same.txt" }, f.a),
    f.call("example.a", "pal.fs.read", { path: "same.txt" }, f.b),
  ]);
  expect([(a as any).content, (b as any).content]).toEqual(["A", "B"]);
  f.scope.abort();
  f.enabled.delete("example.a");
  f.enabled.add("example.a");
  await expect(
    f.call("example.a", "pal.fs.read", { path: "same.txt" }),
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
        "pal.fs.read",
        { path: join(f.a, "same.txt") },
        "ssh://remote/",
      ),
    ).rejects.toThrow("PermissionDenied");
    await expect(
      f.call(
        "example.a",
        "pal.fs.read",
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
    f.call("example.a", "pal.fs.read", { path: "linked/same.txt" }),
  ).rejects.toThrow("PermissionDenied");
  await expect(
    f.call("example.a", "pal.fs.write", {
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
  const first = (await f.call("example.a", "pal.fs.read", {
    operation: "directory",
    path: ".",
    offset: 0,
  })) as any;
  expect(first.entries).toHaveLength(200);
  expect(first.nextOffset).toBe(200);
  const second = (await f.call("example.a", "pal.fs.read", {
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
    f.call("example.a", "pal.fs.read", { operation: "directory", path: f.b }),
  ).rejects.toThrow("PermissionDenied");
  await expect(
    f.call("example.a", "pal.fs.read", {
      operation: "directory",
      path: ".",
      offset: -1,
    }),
  ).rejects.toThrow();
  const pending = f.call("example.a", "pal.fs.read", {
    operation: "directory",
    path: ".",
  });
  f.scope.abort(new Error("Project switched"));
  await expect(pending).rejects.toThrow();
});
