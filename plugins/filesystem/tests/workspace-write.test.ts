import { it, expect, vi } from "vitest";
import {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  readdir,
  symlink,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceWriter } from "../src/write";
import { activateForTest as activate } from "./command-fixture";

async function fixture(
  run: (
    root: string,
    writer: WorkspaceWriter,
    context: {
      workspacePath: string;
      sessionId: string;
      projectId: string;
      runId: string;
      signal: AbortSignal;
    },
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "yomni-write-"));
  try {
    await run(root, new WorkspaceWriter(), {
      workspacePath: root,
      sessionId: "s",
      projectId: "p",
      runId: "r",
      signal: new AbortController().signal,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const previewId = (value: unknown) =>
  (value as { previewId: string }).previewId;

it("creation is preview-only until apply, creates parents, refuses clobber and replay", () =>
  fixture(async (root, writer, context) => {
    const input = { path: "nested/hello.txt", content: "你好\r\n" };
    const review = await writer.inspect("create", input, context);
    expect(review).toMatchObject({
      status: "preview",
      before: "",
      after: input.content,
    });
    expect(await readdir(root)).toEqual([]);
    const id = previewId(await writer.execute("create", input, context));
    expect(await readdir(root)).toEqual([]);
    await expect(
      writer.execute(
        "create",
        { ...input, content: "changed", mode: "apply", previewId: id },
        context,
      ),
    ).rejects.toThrow("preview");
    await expect(
      writer.execute(
        "create",
        { ...input, mode: "apply", previewId: id },
        { ...context, sessionId: "other" },
      ),
    ).rejects.toThrow("preview");
    await writer.execute(
      "create",
      { ...input, mode: "apply", previewId: id },
      context,
    );
    expect(await readFile(join(root, input.path), "utf8")).toBe(input.content);
    await expect(
      writer.execute(
        "create",
        { ...input, mode: "apply", previewId: id },
        context,
      ),
    ).rejects.toThrow("preview");
    await expect(writer.execute("create", input, context)).rejects.toThrow(
      "exists",
    );
    expect(await readdir(join(root, "nested"))).toEqual(["hello.txt"]);
  }));

it("exact edit preserves BOM/CRLF, refuses ambiguity/no-op and detects concurrent changes", () =>
  fixture(async (root, writer, context) => {
    const path = join(root, "file.txt");
    const original = "\uFEFFone\r\none\r\n";
    await writeFile(path, original);
    const input = {
      path: "file.txt",
      searchContent: "one",
      replaceContent: "two",
    };
    await expect(writer.execute("edit", input, context)).rejects.toThrow(
      "Ambiguous",
    );
    await expect(
      writer.execute("edit", { ...input, searchContent: "missing" }, context),
    ).rejects.toThrow("not found");
    const args = { ...input, occurrence: 2 };
    let id = previewId(await writer.execute("edit", args, context));
    await writeFile(path, "external change");
    await expect(
      writer.execute(
        "edit",
        { ...args, mode: "apply", previewId: id },
        context,
      ),
    ).rejects.toThrow("changed");
    expect(await readFile(path, "utf8")).toBe("external change");
    await writeFile(path, original);
    id = previewId(await writer.execute("edit", args, context));
    await writer.execute(
      "edit",
      { ...args, mode: "apply", previewId: id },
      context,
    );
    expect(await readFile(path, "utf8")).toBe("\uFEFFone\r\ntwo\r\n");
    await expect(
      writer.execute("edit", { ...input, searchContent: "two" }, context),
    ).rejects.toThrow("No changes");
  }));

it("rejects invalid filesystem targets, binary and oversized data; cancellation does not write", () =>
  fixture(async (root, writer, context) => {
    for (const path of ["."])
      await expect(
        writer.execute("create", { path, content: "x" }, context),
      ).rejects.toThrow();
    await writeFile(join(root, "binary"), Buffer.from([0, 1]));
    await expect(
      writer.execute(
        "create",
        { path: "binary", content: "x", overwrite: true },
        context,
      ),
    ).rejects.toThrow("Binary");
    await expect(
      writer.execute(
        "create",
        { path: "huge", content: "你".repeat(800000) },
        context,
      ),
    ).rejects.toThrow("2 MiB");
    await mkdir(join(root, "actual"));
    await symlink(join(root, "actual"), join(root, "linked"), "junction");
    const linked = { path: "linked/x", content: "x" };
    const linkedId = previewId(await writer.execute("create", linked, context));
    await writer.execute(
      "create",
      { ...linked, mode: "apply", previewId: linkedId },
      context,
    );
    expect(await readFile(join(root, "actual/x"), "utf8")).toBe("x");
    const input = { path: "cancelled", content: "x" };
    const id = previewId(await writer.execute("create", input, context));
    await expect(
      writer.execute(
        "create",
        { ...input, previewId: id, mode: "apply" },
        { ...context, signal: AbortSignal.abort() },
      ),
    ).rejects.toThrow();
    await expect(readFile(join(root, "cancelled"))).rejects.toThrow();
  }));

it("real kernel approval denial cannot apply a write", () =>
  fixture(async (root, _writer, context) => {
    const fixture = await activate({
      storagePath: root,
      signal: context.signal,
    });
    await fixture.client.setApprovalMode("ask");
    const executor = await fixture.client.openExecutor(context);
    const input = { path: "denied.txt", content: "hello" };
    const execution = executor.execute(
      { id: "apply", name: "filesystem_create", input },
      context,
    );
    let approvalId = "";
    await vi.waitFor(async () => {
      const snapshot = await fixture.client.approvals();
      expect(snapshot.pending).toHaveLength(1);
      approvalId = snapshot.pending[0]!.id;
    });
    await fixture.client.resolveApproval(approvalId, false);
    expect(JSON.parse(await execution)).toMatchObject({
      error: "PERMISSION_DENIED",
      reason: "user_rejected",
      retryable: false,
    });
    await expect(readFile(join(root, "denied.txt"))).rejects.toThrow();
  }));

it("attests to edits only after a successful create in this run with unchanged bytes", () =>
  fixture(async (root, writer, context) => {
    const input = {path:"report.txt", content:"one"};
    const result = await writer.execute("create", input, context);
    expect(result).toMatchObject({runFile:"create"});
    await writer.execute("create", {...input,mode:"apply",previewId:previewId(result)},context);
    const edit = {path:input.path,searchContent:"one",replaceContent:"two"};
    expect(await writer.execute("edit",edit,{...context,runId:"other"})).not.toHaveProperty("runFile");
    const plan = await writer.execute("edit",edit,context);
    expect(plan).toMatchObject({runFile:"update"});
    await writer.execute("edit",{...edit,mode:"apply",previewId:previewId(plan)},context);
    expect(await writer.execute("edit",{...edit,searchContent:"two",replaceContent:"three"},context)).toMatchObject({runFile:"update"});
    await writeFile(join(root,input.path),"one (manual)");
    expect(await writer.execute("edit",edit,context)).not.toHaveProperty("runFile");
  }));
