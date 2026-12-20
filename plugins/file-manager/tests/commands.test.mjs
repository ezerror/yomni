import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pluginContext } from "./plugin-context.mjs";

const require = createRequire(import.meta.url);
const activate = (...args) => {
  const entry = require.resolve("../dist/index.cjs");
  delete require.cache[entry];
  return require(entry).activate(...args);
};
test("provides and consumes are the single source of command metadata", () =>
  fixture(async ({ contributions }) => {
    const manifest = JSON.parse(
      readFileSync(new URL("../yomni-manifest.json", import.meta.url), "utf8"),
    );
    assert.deepEqual(manifest.permissions, ["yomni.composer.write"]);
    assert.deepEqual(manifest.optionalPermissions, manifest.permissions);
    assert.equal(manifest.consumes.composerDraftEdits.optional, true);
    assert.equal(manifest.promptSections[0].mode, "static");
    assert.equal(manifest.extensions, undefined);
    assert.deepEqual(
      manifest.declarations.consumes.commands.map((c) => c.id),
      [
        "yomni.fs.read",
        "yomni.fs.write",
        "yomni.process.start",
        "yomni.process.read",
        "yomni.process.release",
        "yomni.files.open",
        "yomni.host.browser.open",
        "yomni.terminal.open",
        "yomni.files.add-to-chat",
        "yomni.files.save-as",
        "yomni.dialog.alert",
        "yomni.dialog.confirm",
        "yomni.dialog.prompt",
        "yomni.host.interaction.close",
        "yomni.host.interaction.list",
        "yomni.host.interaction.respond",
        "yomni.host.interaction.action",
        "yomni.toast.show",
        "yomni.frontend.context",
      ],
    );
    assert.equal(manifest.declarations.consumes.host, undefined);
    assert.deepEqual(
      contributions.commands.map(({ run, ...metadata }) => metadata),
      manifest.declarations.provides.commands,
    );
  }));

test("quick searches can qualify the file name with a directory", () =>
  fixture(async ({ a, run, lifetime }) => {
    await mkdir(join(a, "todo"));
    await writeFile(join(a, "index.html"), "root");
    await writeFile(join(a, "todo", "index.html"), "todo");
    const search = await run(
      "search",
      { query: "todo\\index.html" },
      a,
      lifetime.signal,
    );
    assert.deepEqual(
      search.result.entries.map(({ path }) => path),
      ["todo/index.html"],
    );
  }));

test("file panel distinguishes an unselected workspace from an unreadable directory", () =>
  fixture(async ({ a, contributions, lifetime }) => {
    const render = contributions.renderers[0].render;
    const request = { locale: "en" };
    const context = { signal: lifetime.signal };
    const unselected = await render(request, context);
    assert.equal(unselected.data.workspaceRequired, true);
    assert.equal(unselected.data.rootError, undefined);

    const unavailable = await render(request, {
      ...context,
      workspacePath: join(a, "missing"),
    });
    assert.equal(unavailable.data.workspaceRequired, undefined);
    assert.match(unavailable.data.rootError, /ENOENT/);
  }));

test("directory references display and read the referenced directory instead of the project root", () =>
  fixture(async ({ a, b, run, contributions, lifetime }) => {
    await writeFile(join(a, "project.txt"), "project");
    await writeFile(join(b, "referenced.txt"), "reference");
    const resource = JSON.stringify({ path: b });
    const context = { workspacePath: a, signal: lifetime.signal };
    const view = await contributions.renderers[0].render(
      { resource, locale: "en" },
      context,
    );
    assert.equal(view.data.rootName, "b");
    assert.equal(view.data.allowPluginMenu, false);
    assert.deepEqual(
      view.data.rootEntries.map((entry) => entry.name),
      ["referenced.txt"],
    );
    assert.equal(view.data.resourceError, undefined);
    const listing = await run(
      "list",
      { path: "" },
      a,
      lifetime.signal,
      resource,
    );
    assert.equal(listing.root, b);
    assert.deepEqual(
      listing.result.entries.map((entry) => entry.name),
      ["referenced.txt"],
    );
    const file = await run(
      "read",
      { path: "referenced.txt" },
      a,
      lifetime.signal,
      resource,
    );
    assert.equal(file.result.content, "reference");
    await assert.rejects(
      run(
        "create",
        { path: "new.txt", kind: "file" },
        a,
        lifetime.signal,
        resource,
      ),
    );
  }));

test("opening the workspace root as a directory reference keeps project actions", () =>
  fixture(async ({ a, run, contributions, lifetime }) => {
    const resource = JSON.stringify({ path: a });
    const context = { workspacePath: a, signal: lifetime.signal };
    const view = await contributions.renderers[0].render(
      { resource, locale: "en" },
      context,
    );
    assert.equal(view.data.rootError, undefined);
    assert.equal(view.data.resourceError, undefined);
    assert.equal(view.data.allowPluginMenu, true);
    assert.equal(view.data.menuBasePath, "");
    await run(
      "create",
      { path: "new.txt", kind: "file" },
      a,
      lifetime.signal,
      resource,
    );
    assert.equal(await readFile(join(a, "new.txt"), "utf8"), "");
  }));

async function fixture(operation, { statusPageSize, orderStatus } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-file-commands-"));
  const a = join(directory, "a"),
    b = join(directory, "b");
  await mkdir(a);
  await mkdir(b);
  const lifetime = new AbortController();
  const opened = [];
  const textReads = [];
  const host = pluginContext({
    storagePath: join(directory, "private"),
    panels: { open: async (...args) => opened.push(args) },
    signal: lifetime.signal,
  });
  const contributions = await activate(host);
  const commands = new Map(
    contributions.commands.map((command) => [command.id, command]),
  );
  const processes = new Map();
  let statusReads = 0;
  let releases = 0;
  const hostFile = async (id, input) => {
    if (id === "yomni.process.start") {
      const key = String(processes.size + releases);
      const pending = promisify(execFile)(input.executable, input.args, {
        cwd: input.cwd,
        windowsHide: true,
        timeout: input.timeoutMs,
      }).then(
        (r) => ({ code: 0, ...r }),
        (e) => ({
          code: e.code,
          stdout: e.stdout ?? "",
          stderr: e.stderr ?? "",
        }),
      );
      processes.set(key, { pending, status: input.args.includes("status") });
      return { processId: key };
    }
    if (id === "yomni.process.read") {
      const process = processes.get(input.processId);
      const result = await process.pending;
      if (process.status) {
        statusReads++;
        const output = orderStatus ? orderStatus(result.stdout) : result.stdout;
        const nextCursor = Math.min(
          output.length,
          input.cursor + (statusPageSize ?? input.maxChars),
        );
        const hasMore = nextCursor < output.length;
        return {
          status: "exited",
          nextCursor,
          hasMore,
          exit: { code: result.code },
          chunks: [
            { stream: "stdout", data: output.slice(input.cursor, nextCursor) },
            ...(hasMore ? [] : [{ stream: "stderr", data: result.stderr }]),
          ],
        };
      }
      return {
        status: "exited",
        nextCursor: 1,
        hasMore: false,
        exit: { code: result.code },
        chunks: [
          { stream: "stdout", data: result.stdout },
          { stream: "stderr", data: result.stderr },
        ],
      };
    }
    if (id === "yomni.process.release") {
      processes.delete(input.processId);
      releases++;
      return;
    }

    if (id !== "yomni.fs.read" && id !== "yomni.fs.write")
      throw new Error("Unexpected command: " + id);
    const { path, operation } = input;
    if (operation === "snapshot") {
      const content = (await readFile(path)).toString("base64");
      return { content, version: content };
    }
    if (operation === "commit") {
      const [item] = input.changes;
      assert.equal(item.expectedVersion, (await readFile(path)).toString("base64"));
      await writeFile(path, Buffer.from(item.content, "base64"));
      return;
    }
    if (id === "yomni.fs.read") {
      if (operation === "realpath") return nodeFs.realpath(path);
      if (operation === "stat" || operation === "lstat") {
        const i = await nodeFs[operation](path);
        return {
          size: i.size,
          mtimeMs: i.mtimeMs,
          mode: i.mode,
          file: i.isFile(),
          directory: i.isDirectory(),
          symlink: i.isSymbolicLink(),
        };
      }
      if (operation === "list")
        return (await nodeFs.readdir(path, { withFileTypes: true })).map(
          (i) => ({
            name: i.name,
            file: i.isFile(),
            directory: i.isDirectory(),
            symlink: i.isSymbolicLink(),
          }),
        );
      if (operation === "preview") {
        const info = await nodeFs.stat(path);
        return {
          url: "http://127.0.0.1:1234/opaque",
          mimeType: "application/octet-stream",
          size: info.size,
          version: `${info.mtimeMs}:${info.size}`,
        };
      }
      if (operation === "readChunk") {
        textReads.push({ offset: input.offset, length: input.length });
        const handle = await nodeFs.open(path, "r");
        try {
          const info = await handle.stat();
          const version = `${info.mtimeMs}:${info.size}`;
          if (input.expectedVersion && input.expectedVersion !== version)
            throw new Error("File changed");
          const identity = `${info.dev}:${info.ino}:${info.ctimeMs}`;
          if (input.expectedIdentity && input.expectedIdentity !== identity)
            throw new Error("File identity changed");
          const buffer = Buffer.alloc(
            Math.min(input.length, Math.max(0, info.size - input.offset)),
          );
          const { bytesRead } = await handle.read(
            buffer,
            0,
            buffer.length,
            input.offset,
          );
          return {
            content: buffer.subarray(0, bytesRead).toString("base64"),
            version,
            identity,
            size: info.size,
            nextOffset: input.offset + bytesRead,
            eof: input.offset + bytesRead >= info.size,
          };
        } finally {
          await handle.close();
        }
      }
      const bytes = await nodeFs.readFile(path);
      return {
        content: bytes.toString(
          input.encoding === "base64" ? "base64" : "utf8",
        ),
      };
    }
    if (operation === "mkdir") return nodeFs.mkdir(path);
    if (operation === "create")
      return nodeFs.writeFile(path, "", { flag: "wx" });
    if (operation === "rename") return nodeFs.rename(path, input.target);
    if (operation === "remove")
      return nodeFs.rm(path, {
        recursive: (await nodeFs.stat(path)).isDirectory(),
      });
    const info = await nodeFs.stat(path);
    if (input.expectedVersion !== `${info.mtimeMs}:${info.size}`)
      throw new Error("文件已被其他程序修改");
    await nodeFs.writeFile(path, input.content);
    const next = await nodeFs.stat(path);
    return { version: `${next.mtimeMs}:${next.size}` };
  };
  for (const panel of contributions.renderers) {
    const render = panel.render;
    panel.render = (request, context) =>
      render(request, context, {
        request,
        context,
        command: { execute: hostFile },
      });
  }
  const run = (name, input, root = a, signal = lifetime.signal, resource) =>
    commands.get(`yomni.file-manager.${name}`).run(input, {
      context: {
        projectId: root === a ? "a" : "b",
        sessionId: "session",
        workspacePath: root,
        runId: "ui",
        signal,
      },
      request: {
        id: "yomni.file-manager.panel",
        sessionId: "session",
        locale: "en",
        ...(resource ? { resource } : {}),
      },
      command: { execute: hostFile },
    });
  try {
    await operation({
      a,
      b,
      run,
      contributions,
      lifetime,
      opened,
      textReads,
      processes,
      statusReads: () => statusReads,
      releases: () => releases,
    });
  } finally {
    await host.lifetime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}

test("registers owner-bound commands and one following panel without legacy act", () =>
  fixture(async ({ contributions }) => {
    assert.equal(contributions.commands.length, 17);
    assert.deepEqual(contributions.slots, [
      {
        id: "yomni.file-manager.ui.file.menu",
        version: 1,
        kind: { id: "yomni.ui.file.menu", version: 1 },
      },
    ]);
    assert.ok(
      contributions.commands.every(
        (command) =>
          command.id.startsWith("yomni.file-manager.") &&
          typeof command.run === "function",
      ),
    );
    const panel = contributions.renderers[0];
    assert.equal(panel.id, "yomni.file-manager.panel");
    assert.equal(panel.scope, "project");
    assert.equal(panel.act, undefined);
    assert.equal(panel.commands.length, contributions.commands.length - 1 + 3);
  }));

test("creates, reads, saves with version checking, renames and deletes", () =>
  fixture(async ({ a, run }) => {
    await run("create", { path: "file.txt", kind: "file" });
    const opened = (await run("read", { path: "file.txt" })).result;
    await run("save", {
      path: "file.txt",
      content: "hello",
      version: opened.version,
    });
    assert.equal(await readFile(join(a, "file.txt"), "utf8"), "hello");
    await assert.rejects(
      run("save", {
        path: "file.txt",
        content: "stale",
        version: opened.version,
      }),
      /其他程序修改/,
    );
    await run("rename", { path: "file.txt", target: "renamed.txt" });
    assert.equal(
      (await run("list", { path: "" })).result.entries[0].path,
      "renamed.txt",
    );
    await run("delete", { path: "renamed.txt" });
    assert.deepEqual((await run("list", { path: "" })).result.entries, []);
  }));

test("keeps concurrent workspace data separate and rejects path escape", () =>
  fixture(async ({ a, b, run }) => {
    await writeFile(join(a, "same.txt"), "A");
    await writeFile(join(b, "same.txt"), "B");
    const [one, two] = await Promise.all([
      run("read", { path: "same.txt" }, a),
      run("read", { path: "same.txt" }, b),
    ]);
    assert.equal(one.result.content, "A");
    assert.equal(two.result.content, "B");
    await assert.rejects(run("read", { path: "../b/same.txt" }), /项目范围/);
    await assert.rejects(run("read", { path: ".git/config" }), /不允许访问/);
  }));

test("revoked requests cannot mutate files or return search results", () =>
  fixture(async ({ a, run }) => {
    const old = new AbortController();
    old.abort(new Error("Old directory revoked"));
    await assert.rejects(
      run("create", { path: "old.txt", kind: "file" }, a, old.signal),
      /revoked/,
    );
    await assert.rejects(
      run("search", { query: "txt" }, a, old.signal),
      /revoked/,
    );
    assert.deepEqual((await run("list", { path: "" })).result.entries, []);
  }));

test("external resource panels cannot write into the current workspace", () =>
  fixture(async ({ a, b, run }) => {
    await writeFile(join(b, "outside.txt"), "outside");
    await assert.rejects(
      run(
        "create",
        { path: "new.txt", kind: "file" },
        a,
        undefined,
        JSON.stringify({ path: join(b, "outside.txt") }),
      ),
      /只读预览/,
    );
    assert.equal(await readFile(join(b, "outside.txt"), "utf8"), "outside");
  }));

test("relative directory references are resolved once and stay within their own subtree", () =>
  fixture(async ({ a, run, contributions, lifetime }) => {
    await mkdir(join(a, "nested"));
    await writeFile(join(a, "nested", "inside.txt"), "inside");
    const resource = JSON.stringify({ path: "nested" });
    const view = await contributions.renderers[0].render(
      { resource, locale: "en" },
      { workspacePath: a, signal: lifetime.signal },
    );
    assert.equal(view.data.rootName, "nested");
    assert.equal(view.data.menuBasePath, "nested");
    assert.equal(view.data.resourceError, undefined);
    assert.deepEqual(
      view.data.rootEntries.map((entry) => entry.name),
      ["inside.txt"],
    );
    assert.equal(
      (await run("read", { path: "inside.txt" }, a, lifetime.signal, resource))
        .result.content,
      "inside",
    );
  }));

test("publishes read-only commands for composition without legacy command stubs", () =>
  fixture(async ({ contributions }) => {
    for (const command of contributions.commands) {
      const name = command.id.split(".").at(-1);
      assert.equal(
        command.visibility,
        ["list", "search", "read", "reveal"].includes(name)
          ? "public"
          : "private",
      );
      assert.equal(command.surfaceOnly, undefined);
      assert.equal(command.execute, undefined);
    }
  }));

test("registers the file capability provider and reveals the exact resource in its own panel", () =>
  fixture(async ({ contributions, run, opened, a, lifetime }) => {
    assert.deepEqual(contributions.providers, [
      {
        id: "yomni.file-manager.panel",
        capability: "yomni.files.open",
        version: 1,
        title: "File Manager",
        command: "yomni.file-manager.reveal",
      },
    ]);
    const path = join(a, "exact.txt");
    assert.deepEqual(await run("reveal", { path }), {
      opened: false,
      fileManagerTarget: path,
    });
    assert.equal(opened.length, 0);
    lifetime.abort();
    await assert.rejects(run("reveal", { path }));
    assert.equal(opened.length, 0);
  }));

test("reads sibling file associations in one authorized Shell request", {
  skip: process.platform !== "win32",
}, () =>
  fixture(async ({ a, run, processes, releases }) => {
    await writeFile(join(a, "note.txt"), "");
    await writeFile(join(a, "sample.json"), "{}");
    await assert.rejects(run("default-application", {
      path: "../b/secret.txt", nearby: [".json"],
    }));
    assert.equal(releases(), 0);
    const batch = await run("default-application", {
      path: "note.txt", nearby: [".json", ".txt"],
    });
    assert.equal(releases(), 1);
    assert.equal(processes.size, 0);
    assert.equal(batch.nearbyApplications.length, 2);
    assert.deepEqual(batch.nearbyApplications[1], batch.defaultApplication ?? null);
    const single = await run("default-application", { path: "sample.json" });
    assert.deepEqual(batch.nearbyApplications[0], single.defaultApplication ?? null);
    assert.equal(releases(), 2);
  }));

test("Git status uses request processes, handles nested roots and releases failures", () =>
  fixture(async ({ a, run, processes, releases }) => {
    await assert.rejects(run("git-status", {}));
    assert.equal(processes.size, 0);
    const failedReleases = releases();
    execFileSync("git", ["init", "-q"], { cwd: a, windowsHide: true });
    await mkdir(join(a, "nested"));
    await writeFile(join(a, "nested", "hello world.js"), "hello");
    await writeFile(join(a, "outside.js"), "outside");
    const result = await run("git-status", {}, join(a, "nested"));
    assert.deepEqual(result.result.entries, [
      { path: "hello world.js", status: "untracked" },
    ]);
    assert.equal(processes.size, 0);
    assert.equal(releases(), failedReleases + 2);
  }));

function statusRepository(root) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    });
  git("init", "-qb", "main");
  git("config", "user.name", "Git status fixture");
  git("config", "user.email", "status@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", join(root, "no-hooks"));
  return git;
}

test("ORCA Git status retains both paths of a rename", () =>
  fixture(async ({ a, run }) => {
    const git = statusRepository(a);
    const directory = join(a, " scope");
    await mkdir(directory);
    await writeFile(join(directory, "old name.ts"), "unchanged\n");
    git("add", ".");
    git("commit", "-qm", "seed");
    git("mv", " scope/old name.ts", " scope/new name.ts");
    const result = await run("git-status", {}, directory);
    assert.deepEqual(result.result.entries, [
      {
        path: "new name.ts",
        oldPath: "old name.ts",
        status: "renamed",
        staged: true,
      },
    ]);
  }));

test("ORCA Git status assembles a record split across process reads", () =>
  fixture(
    async ({ a, run, statusReads }) => {
      statusRepository(a);
      const path = "partial-name with spaces — 회의.txt";
      await writeFile(join(a, path), "untracked\n");
      const result = await run("git-status", {});
      assert.deepEqual(result.result.entries, [{ path, status: "untracked" }]);
      assert.ok(statusReads() > 1);
    },
    { statusPageSize: 7 },
  ));

test("ORCA Git status retains an unmerged record in stream order", () =>
  fixture(
    async ({ a, run }) => {
      const git = statusRepository(a);
      const tracked = join(a, "conflict.ts");
      await writeFile(tracked, "base\n");
      git("add", "conflict.ts");
      git("commit", "-qm", "seed");
      git("branch", "other");
      await writeFile(tracked, "main\n");
      git("commit", "-qam", "main change");
      git("switch", "-q", "other");
      await writeFile(tracked, "other\n");
      git("commit", "-qam", "other change");
      assert.throws(() => git("merge", "main"), { status: 1 });
      await writeFile(join(a, "before.ts"), "before\n");
      await writeFile(join(a, "after.ts"), "after\n");
      const result = await run("git-status", {});
      assert.deepEqual(result.result.entries, [
        { path: "before.ts", status: "untracked" },
        { path: "conflict.ts", status: "modified", conflicted: true },
        { path: "after.ts", status: "untracked" },
      ]);
    },
    {
      orderStatus(output) {
        const records = output.split("\0").filter(Boolean);
        const ordered = ["?? before.ts", "UU conflict.ts", "?? after.ts"];
        assert.deepEqual(new Set(records), new Set(ordered));
        return [...ordered, ""].join("\0");
      },
    },
  ));

test("ORCA Git status lists untracked descendants in place", () =>
  fixture(async ({ a, run }) => {
    const git = statusRepository(a);
    const tracked = join(a, "tracked.ts");
    await writeFile(tracked, "base\n");
    git("add", "tracked.ts");
    git("commit", "-qm", "seed");
    await writeFile(tracked, "changed\n");
    const paths = ["a/1", "a/x/2", "b.txt", "c/3", "c/4", "d.txt"];
    for (const path of paths) {
      await mkdir(dirname(join(a, path)), { recursive: true });
      await writeFile(join(a, path), "untracked\n");
    }
    const result = await run("git-status", {});
    assert.deepEqual(result.result.entries, [
      { path: "tracked.ts", status: "modified", unstaged: true },
      ...paths.map((path) => ({ path, status: "untracked" })),
    ]);
  }));

test("media and documents use resource URLs instead of reading bytes as text", () =>
  fixture(async ({ a, run }) => {
    for (const name of [
      "clip.mp4",
      "sound.mp3",
      "picture.svg",
      "report.pdf",
      "notes.docx",
      "slides.pptx",
      "table.xlsx",
    ]) {
      await writeFile(join(a, name), Buffer.from([0, 1, 2]));
      const { result } = await run("read", { path: name });
      assert.equal(result.source, "http://127.0.0.1:1234/opaque");
      assert.equal(result.readOnly, true);
      assert.equal(result.content, "");
      await assert.rejects(
        run("save", {
          path: name,
          content: "overwrite",
          version: result.version,
        }),
        /仅支持预览/,
      );
      assert.deepEqual(await readFile(join(a, name)), Buffer.from([0, 1, 2]));
    }
  }));

test("opens and saves text above the old 2 MiB limit", () =>
  fixture(async ({ a, run }) => {
    const content = "a".repeat(3 * 1024 * 1024);
    await writeFile(join(a, "medium.txt"), content);
    const { result } = await run("read", { path: "medium.txt" });
    assert.equal(result.content, content);
    assert.equal(result.readOnly, undefined);
    await run("save", {
      path: "medium.txt",
      content: content + "end",
      version: result.version,
    });
    assert.equal(
      (await readFile(join(a, "medium.txt"), "utf8")).length,
      content.length + 3,
    );
  }));

test("pages large UTF-8 text without breaking characters and rejects partial saves", () =>
  fixture(async ({ a, run }) => {
    const content = "中".repeat(4 * 1024 * 1024);
    await writeFile(join(a, "large.txt"), content);
    const { result: first } = await run("read", { path: "large.txt" });
    assert.equal(first.readOnly, true);
    assert.ok(first.content.length < content.length);
    assert.ok(!first.content.includes("�"));
    const { result: next } = await run("read", {
      path: "large.txt",
      offset: first.textPage.nextOffset,
      version: first.version,
    });
    assert.ok(!next.content.includes("�"));
    assert.equal(
      first.content + next.content,
      content.slice(0, first.content.length + next.content.length),
    );
    await assert.rejects(
      run("save", {
        path: "large.txt",
        content: first.content,
        version: first.version,
      }),
      /分页只读/,
    );
    await writeFile(join(a, "large.txt"), "changed");
    await assert.rejects(
      run("read", {
        path: "large.txt",
        offset: first.textPage.nextOffset,
        version: first.version,
      }),
      /changed/,
    );
  }));

test("seeks large UTF-8 previews by file line and reuses versioned offsets", () =>
  fixture(async ({ a, run, textReads }) => {
    const path = "deep.txt";
    const target = 4100;
    const prefix = "前".repeat(900) + "\r\n";
    const content = prefix.repeat(target - 1) + "第一个标记\r\n最后一行";
    await writeFile(join(a, path), content);
    const { result: first } = await run("read", { path });
    assert.equal(first.textPage.startLine, 1);
    assert.equal(first.content.endsWith("\r\n"), true);
    const { result: located } = await run("read", {
      path,
      line: target,
      version: first.version,
      identity: first.textPage.identity,
    });
    assert.equal(located.textPage.startLine, target);
    assert.equal(
      located.textPage.offset,
      Buffer.byteLength(prefix) * (target - 1),
    );
    assert.equal(located.content, "第一个标记\r\n最后一行");
    assert.ok(
      textReads.length > 2 &&
        textReads.every(({ length }) => length <= 1024 * 1024),
    );

    textReads.length = 0;
    const { result: repeated } = await run("read", {
      path,
      line: target,
      version: first.version,
      identity: first.textPage.identity,
    });
    assert.equal(repeated.content, located.content);
    assert.deepEqual(textReads, [
      { offset: located.textPage.offset, length: 256 * 1024 },
    ]);
    const { result: eof } = await run("read", { path, line: target + 100 });
    assert.equal(eof.textPage.startLine, target + 1);
    assert.equal(eof.content, "最后一行");
    await writeFile(join(a, path), "changed\n");
    await assert.rejects(
      run("read", { path, line: target, version: first.version }),
      /changed/i,
    );
  }));

test("defers large resource text outside the serialized initial view and shows binary as unsupported", () =>
  fixture(async ({ a, run, contributions, lifetime }) => {
    await writeFile(join(a, "deferred.txt"), "a".repeat(6 * 1024 * 1024));
    const view = await contributions.renderers[0].render(
      {
        resource: JSON.stringify({ path: join(a, "deferred.txt") }),
        locale: "zh",
      },
      { workspacePath: a, signal: lifetime.signal },
    );
    assert.equal(view.data.resourceFile.deferred, true);
    assert.equal(view.data.resourceFile.content, "");
    await writeFile(join(a, "unknown.bin"), Buffer.from([1, 0, 2]));
    const { result } = await run("read", { path: "unknown.bin" });
    assert.equal(result.previewKind, "unsupported");
    assert.equal(result.readOnly, true);
  }));

test("office versions preserve the original, reject stale writes and allow undoing a restore", () =>
  fixture(async ({ a, run }) => {
    const path = "Q4.xlsx";
    const original = Buffer.from("PK\x03\x04original").toString("base64");
    const content = Buffer.from("PK\x03\x04changed").toString("base64");
    await writeFile(join(a, path), Buffer.from(original, "base64"));
    const command = async (action, options = {}) =>
      (await run("document", {path,action,...options})).document;
    const first = await command("read");
    const changed = await command("save", {version:first.version,content});
    assert.equal(changed.content, content);
    await assert.rejects(command("save", {version:first.version,content:original}));
    const revision = changed.history[0].id;
    assert.equal((await command("preview", {revision})).content, original);
    assert.equal((await command("read")).content, content);
    const restored = await command("restore", {version:changed.version,revision});
    assert.equal(restored.content,original);
    assert.equal((await command("preview",{revision:restored.history[0].id})).content,content);
    await assert.rejects(command("preview", {revision:"../outside"}));
  }));
