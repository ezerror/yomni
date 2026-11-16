import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { activateForTest as activate } from "./command-fixture";

it("reads bounded numbered lines and accepts absolute and parent paths", async () => {
  const parent = await mkdtemp(join(tmpdir(), "yomni-workspace-test-"));
  const root = join(parent, "project");
  await mkdir(root);
  try {
    await writeFile(join(root, "sample.txt"), "one\ntwo\nthree");
    const fixture = await activate({
      pluginId: "yomni.filesystem",
      storagePath: root,
      readDirectories: [parent],
      grantedPermissions: new Set(["yomni.fs.read"]),
      signal: new AbortController().signal,
    });
    const context = {
      sessionId: "s",
      runId: "r",
      workspacePath: root,
      signal: new AbortController().signal,
    };
    const executor = await fixture.client.openExecutor(context);
    let call = 0;
    const read = async (input: unknown) => {
      const result = JSON.parse(
        await executor.execute(
          { id: `read-${++call}`, name: "filesystem_read", input },
          context,
          1_000_000,
        ),
      );
      if (result.error) throw new Error(result.message ?? result.error);
      return result;
    };
    const definition = executor
      .catalog()
      .find((tool) => tool.id === "filesystem_read")!;
    expect(
      executor
        .catalog()
        .map((item) => item.id)
        .sort(),
    ).toEqual(
      [
        "filesystem_read",
        "filesystem_create",
        "filesystem_replace_edit",
        "filesystem_copy",
      ].sort(),
    );
    expect(await read({ path: "." })).toMatchObject({
      type: "directory",
      empty: false,
      entries: [{ name: "sample.txt", type: "file" }],
      hasMore: false,
    });
    await Promise.all(
      Array.from({ length: 201 }, (_, index) =>
        writeFile(join(root, `entry-${index}`), ""),
      ),
    );
    const first = (await read({ path: "." })) as {
      entries: { name: string }[];
      hasMore: boolean;
      nextOffset: number;
    };
    expect(first.entries).toHaveLength(200);
    expect(first.hasMore).toBe(true);
    const next = (await read({ path: ".", offset: first.nextOffset })) as {
      entries: { name: string }[];
      hasMore: boolean;
    };
    expect(next.entries).toHaveLength(2);
    expect(next.hasMore).toBe(false);
    expect(
      new Set([...first.entries, ...next.entries].map((entry) => entry.name))
        .size,
    ).toBe(202);
    expect(
      await read({ path: "sample.txt", startLine: 2, maxLines: 1 }),
    ).toMatchObject({ content: "2: two", totalLines: 3 });
    expect(await read({ path: ".." })).toMatchObject({
      type: "directory",
    });
    expect(await read({ path: join(root, "sample.txt") })).toMatchObject({
      content: "1: one\n2: two\n3: three",
    });
    expect(definition.inputSchema).not.toHaveProperty("properties.cursor");
    await writeFile(join(root, "sample.txt"), "long line ".repeat(3000));
    expect(await read({ path: "sample.txt" })).toMatchObject({
      content: "1: " + "long line ".repeat(3000),
      hasMore: false,
    });
    await writeFile(join(root, "sample.txt"), "row\n".repeat(350));
    expect(await read({ path: "sample.txt", maxLines: 300 })).toMatchObject({
      totalLines: 350,
      endLine: 300,
      nextLine: 301,
    });
    await writeFile(join(root, "binary"), Buffer.from([0, 1]));
    await expect(read({ path: "binary" })).rejects.toThrow("Binary");
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

it("reports an empty directory without guessing files", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-empty-test-"));
  try {
    const fixture = await activate({
      pluginId: "test",
      storagePath: root,
      grantedPermissions: new Set(["yomni.fs.read"]),
      signal: new AbortController().signal,
    });
    const context = {
      workspacePath: root,
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    const executor = await fixture.client.openExecutor(context);
    expect(
      JSON.parse(
        await executor.execute(
          { id: "empty", name: "filesystem_read", input: { path: "." } },
          context,
        ),
      ),
    ).toEqual({
      type: "directory",
      path: ".",
      entries: [],
      version: expect.any(String),
      empty: true,
      hasMore: false,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
