import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";

const { activate } = createRequire(import.meta.url)("../dist/index.cjs");

test("directory references display and read the referenced directory instead of the project root", () =>
  fixture(async ({ a, b, run, contributions, lifetime }) => {
    await writeFile(join(a, "project.txt"), "project");
    await writeFile(join(b, "referenced.txt"), "reference");
    const resource = JSON.stringify({ path: b });
    const context = { workspacePath: a, signal: lifetime.signal };
    const view = await contributions.ui[0].render(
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

async function fixture(operation) {
  const directory = await mkdtemp(join(tmpdir(), "modera-file-commands-"));
  const a = join(directory, "a"),
    b = join(directory, "b");
  await mkdir(a);
  await mkdir(b);
  const lifetime = new AbortController();
  const contributions = await activate({
    pluginId: "modera.file-manager",
    signal: lifetime.signal,
  });
  const commands = new Map(
    contributions.commands.map((command) => [command.id, command]),
  );
  const run = (name, input, root = a, signal = lifetime.signal, resource) =>
    commands.get(`modera.file-manager.${name}`).run(input, {
      context: {
        projectId: root === a ? "a" : "b",
        sessionId: "session",
        workspacePath: root,
        runId: "ui",
        signal,
      },
      request: {
        id: "modera.file-manager.panel",
        sessionId: "session",
        locale: "en",
        ...(resource ? { resource } : {}),
      },
      commands: {
        execute() {
          throw new Error("No nested command expected");
        },
      },
    });
  try {
    await operation({ a, b, run, contributions, lifetime });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("registers eight owner-bound commands and one following panel without legacy act", () =>
  fixture(async ({ contributions }) => {
    assert.equal(contributions.commands.length, 8);
    assert.deepEqual(contributions.slots, [
      {
        id: "modera.file-manager.ui.file.menu",
        version: 1,
        kind: { id: "ui.file.menu", version: 1 },
      },
    ]);
    assert.ok(
      contributions.commands.every(
        (command) =>
          command.id.startsWith("modera.file-manager.") &&
          typeof command.run === "function",
      ),
    );
    const panel = contributions.ui[0];
    assert.equal(panel.slot, "panel");
    assert.equal(panel.scope, "project");
    assert.equal(panel.act, undefined);
    assert.equal(panel.commands.length, 8);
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
    const view = await contributions.ui[0].render(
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
        ["list", "search", "read"].includes(name) ? "public" : "private",
      );
      assert.equal(command.surfaceOnly, undefined);
      assert.equal(command.execute, undefined);
    }
  }));
