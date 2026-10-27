import { mkdtemp, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import iconv from "iconv-lite";
import { readWorkspace } from "../src/read";
import { WorkspaceWriter } from "../src/write";
import { withFileCommands } from "../src/files";
import { fileCommandTestHost } from "./test-host";

async function fixture(
  run: (
    root: string,
    context: {
      workspacePath: string;
      sessionId: string;
      runId: string;
      signal: AbortSignal;
    },
  ) => Promise<void>,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "df-files-")));
  try {
    await run(root, {
      workspacePath: root,
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    });
  } finally {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
}

it("reads complete large Unicode files, supports line ranges and rejects stale versions", () =>
  fixture(async (root, context) => {
    const contents = "你好🙂abc\n".repeat(180000);
    await writeFile(join(root, "large.txt"), contents);
    const result = (await readWorkspace({ path: "large.txt" }, context)) as {
      content: string;
      version: string;
      hasMore: boolean;
      totalLines: number;
    };
    expect(result.totalLines).toBe(180000);
    expect(result.hasMore).toBe(false);
    expect(result.content).not.toContain("�");
    expect(result.content).toBe(
      Array.from({ length: 180000 }, (_, i) => `${i + 1}: 你好🙂abc`).join(
        "\n",
      ),
    );
    expect(
      await readWorkspace(
        { path: "large.txt", startLine: 1200, endLine: 1201 },
        context,
      ),
    ).toMatchObject({
      content: "1200: 你好🙂abc\n1201: 你好🙂abc",
      startLine: 1200,
      endLine: 1201,
    });
    await writeFile(join(root, "large.txt"), "changed");
    await expect(
      readWorkspace({ path: "large.txt", version: result.version }, context),
    ).rejects.toThrow("changed");
    for (const encoding of ["utf16le", "utf16be", "gb18030"] as const) {
      const text =
        (encoding === "gb18030" ? "" : "\uFEFF") + "第一行\r\n第二行";
      await writeFile(join(root, "encoded.txt"), iconv.encode(text, encoding));
      const options = encoding === "gb18030" ? { encoding } : {};
      expect(
        await readWorkspace({ path: "encoded.txt", ...options }, context),
      ).toMatchObject({ encoding, content: "1: 第一行\n2: 第二行" });
      const writer = new WorkspaceWriter();
      const prepared = await writer.prepare(
        "edit",
        {
          path: "encoded.txt",
          ...options,
          searchContent: "第二行",
          replaceContent: "abc",
        },
        context,
      );
      await writer.execute("edit", prepared.input, context);
      expect(await readFile(join(root, "encoded.txt"))).toEqual(
        iconv.encode(text.replace("第二行", "abc"), encoding),
      );
    }
  }));

it("returns whole small files and long lines without the old row or output caps", () =>
  fixture(async (root, context) => {
    const lines = Array.from({ length: 350 }, (_, i) => `line ${i + 1}`);
    await writeFile(join(root, "rows.txt"), lines.join("\r\n") + "\r\n");
    const full = await readWorkspace({ path: "rows.txt" }, context);
    expect(full).toMatchObject({
      totalLines: 350,
      startLine: 1,
      endLine: 350,
      hasMore: false,
    });
    expect((full as { content: string }).content.split("\n")).toHaveLength(350);
    expect(
      await readWorkspace(
        { path: "rows.txt", startLine: 4, endLine: 2 },
        context,
      ),
    ).toMatchObject({
      content: "2: line 2\n3: line 3\n4: line 4",
      startLine: 2,
      endLine: 4,
    });
    expect(
      await readWorkspace({ path: "rows.txt", startLine: 349 }, context),
    ).toMatchObject({
      content: "349: line 349\n350: line 350",
      hasMore: false,
    });
    expect(
      await readWorkspace({ path: "rows.txt", maxLines: 300 }, context),
    ).toMatchObject({ endLine: 300, hasMore: true, nextLine: 301 });
    expect(
      await readWorkspace({ path: "rows.txt", startLine: 400 }, context),
    ).toMatchObject({ content: "", totalLines: 350, hasMore: false });
    await writeFile(join(root, "long.txt"), "汉🙂".repeat(20000));
    expect(await readWorkspace({ path: "long.txt" }, context)).toMatchObject({
      content: "1: " + "汉🙂".repeat(20000),
      totalLines: 1,
      hasMore: false,
    });
    await writeFile(join(root, "empty.txt"), "");
    expect(await readWorkspace({ path: "empty.txt" }, context)).toMatchObject({
      content: "",
      totalLines: 0,
      hasMore: false,
    });
  }));

it.each(["cancel", "change"])(
  "stops a complete read when the file is %s",
  (mode) =>
    fixture(async (root, context) => {
      const path = join(root, "changing.txt");
      await writeFile(path, "a".repeat(3 * 1024 * 1024));
      const controller = new AbortController();
      const delegate = fileCommandTestHost().commands;
      let chunks = 0;
      const commands = {
        async execute(id: string, input: unknown) {
          const result = await delegate.execute(id, input);
          if ((input as { operation?: string }).operation === "readChunk") {
            chunks++;
            if (mode === "cancel")
              controller.abort(new Error("Reading cancelled"));
            else await writeFile(path, "changed");
          }
          return result;
        },
      };
      await expect(
        withFileCommands(commands, () =>
          readWorkspace(
            { path: "changing.txt" },
            { ...context, signal: controller.signal },
          ),
        ),
      ).rejects.toThrow(mode === "cancel" ? "cancelled" : /changed/i);
      expect(chunks).toBe(1);
    }),
);
