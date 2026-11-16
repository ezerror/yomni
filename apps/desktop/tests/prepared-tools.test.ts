import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  agentToolsRuntime,
  builtOwnerSource,
} from "../../../tools/test-fixtures/agent-tools-runtime";
import { FileCommandService } from "../src/main/plugins/files/file-command-service";
import { modelMessages } from "../../../tools/test-fixtures/default-agent";

async function fixture(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix)),
    controller = new AbortController();
  let files!: FileCommandService;
  const f = await agentToolsRuntime({
    sources: [builtOwnerSource("filesystem")],
    root,
    approvalMode: "ask",
    configure: async (runtime) => {
      files = new FileCommandService(join(root, "grants.json"), () => "test");
      await files.initialize();
      files.register(runtime);
    },
  });
  const context = {
      sessionId: "s",
      runId: "r",
      workspacePath: root,
      signal: controller.signal,
    },
    executor = await f.client.openExecutor(context);
  async function approval() {
    let pending = (await f.client.approvals()).pending;
    await vi.waitFor(async () => {
      pending = (await f.client.approvals()).pending;
      expect(pending).toHaveLength(1);
    });
    return pending[0]!;
  }
  return {
    ...f,
    root,
    controller,
    context,
    executor,
    approval,
    async close() {
      controller.abort();
      await executor.close();
      await f.close();
      files.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

it.each(["allow", "deny", "conflict", "cancel"])(
  "prepares once before approval: %s",
  async (decision) => {
    const f = await fixture("yomni-prepared-");
    try {
      const input = { path: "a.txt", content: "one\ntwo\nthree" };
      const properties = f.executor
        .catalog()
        .find((tool) => tool.id === "filesystem_create")!.inputSchema
        .properties;
      const pending = f.executor.execute(
        { id: "call", name: "filesystem_create", input },
        f.context,
      );
      void pending.catch(() => {});
      const approval = await f.approval();
      await expect(readFile(join(f.root, "a.txt"))).rejects.toThrow();
      expect(approval.call.input).toEqual(input);
      expect(approval.call.approvalPreview).toMatchObject({
        status: "preview",
        after: input.content,
      });
      if (decision === "conflict")
        await writeFile(join(f.root, "a.txt"), "external");
      let result: Record<string, unknown> | undefined;
      if (decision === "cancel") {
        f.controller.abort();
        await expect(pending).rejects.toThrow();
      } else {
        await f.client.resolveApproval(approval.id, decision !== "deny");
        result = JSON.parse(await pending);
      }
      if (decision === "allow") {
        expect(result!.status).toBe("applied");
        expect(await readFile(join(f.root, "a.txt"), "utf8")).toBe(
          input.content,
        );
      } else {
        if (decision !== "cancel") expect(result!.error).toBeTruthy();
        if (decision === "conflict")
          expect(await readFile(join(f.root, "a.txt"), "utf8")).toBe(
            "external",
          );
        else await expect(readFile(join(f.root, "a.txt"))).rejects.toThrow();
      }
      expect(properties).not.toHaveProperty("mode");
      expect(properties).not.toHaveProperty("previewId");
      expect((await f.client.approvals()).pending).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

it.each(["allow", "deny", "conflict", "cancel"])(
  "built filesystem copy previews both files before approval: %s",
  async (decision) => {
    const f = await fixture("yomni-prepared-copy-");
    try {
      await writeFile(join(f.root, "source.txt"), "a\nb\nc\n");
      await writeFile(join(f.root, "target.txt"), "x\ny\n");
      const input = {
        path: "target.txt",
        sourceFilePath: "source.txt",
        sourceStartLine: 2,
        mode: "replace",
        targetLine: 1,
        targetEndLine: 1,
        deleteSource: true,
      };
      const pending = f.executor.execute(
        { id: "copy", name: "filesystem_copy", input },
        f.context,
      );
      void pending.catch(() => {});
      const approval = await f.approval();
      expect(approval.call.input).toEqual(input);
      expect(approval.call.approvalPreview).toMatchObject({
        status: "preview",
        changes: [
          { path: "target.txt", after: "b\ny\n" },
          { path: "source.txt", after: "a\nc\n" },
        ],
      });
      expect(await readFile(join(f.root, "source.txt"), "utf8")).toBe(
        "a\nb\nc\n",
      );
      expect(await readFile(join(f.root, "target.txt"), "utf8")).toBe("x\ny\n");
      if (decision === "conflict")
        await writeFile(join(f.root, "source.txt"), "external");
      let result: Record<string, unknown> | undefined;
      if (decision === "cancel") {
        f.controller.abort();
        await expect(pending).rejects.toThrow();
      } else {
        await f.client.resolveApproval(approval.id, decision !== "deny");
        result = JSON.parse(await pending);
      }
      if (decision === "allow") {
        expect(result!.status).toBe("applied");
        expect(await readFile(join(f.root, "source.txt"), "utf8")).toBe(
          "a\nc\n",
        );
        expect(await readFile(join(f.root, "target.txt"), "utf8")).toBe(
          "b\ny\n",
        );
      } else {
        if (decision !== "cancel") expect(result!.error).toBeTruthy();
        expect(await readFile(join(f.root, "source.txt"), "utf8")).toBe(
          decision === "conflict" ? "external" : "a\nb\nc\n",
        );
        expect(await readFile(join(f.root, "target.txt"), "utf8")).toBe(
          "x\ny\n",
        );
      }
      expect((await f.client.approvals()).pending).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

it("adds an ephemeral language policy without mutating history", async () => {
  const history = [
    { id: "u", role: "user" as const, content: "你好", createdAt: "" },
  ];
  const messages = await modelMessages(history);
  expect(history).toHaveLength(1);
  expect(messages[0]?.role).toBe("system");
  expect(messages[0]?.content).toContain("用户当前请求的语言");
  expect(messages[1]).toBe(history[0]);
});
