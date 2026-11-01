import { ResourceLifetime } from "@anypal/plugin-host";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { builtPlugin } from "./built-plugin";
import { ToolRegistry } from "../../../packages/agent-host/src/tool-registry";
import { ToolExecutor } from "../../../packages/agent-host/src/tool-executor";
import { modelMessages } from "./fixtures/default-agent";

it.each(["allow", "deny", "conflict", "cancel"])(
  "prepares once before approval: %s",
  async (decision) => {
    const root = await mkdtemp(join(tmpdir(), "pal-prepared-"));
    const controller = new AbortController();
    // The workspace plugin is the vehicle for the approval flow; it is loaded
    // from its built package like any installed plugin.
    const workspace = await builtPlugin("filesystem");
    try {
      const grants = new Set<"pal.fs.read" | "pal.fs.write">([
        "pal.fs.read",
        "pal.fs.write",
      ]);
      const contributions = await workspace.module.activate({
        lifetime: new ResourceLifetime(),
        pluginId: workspace.source.manifest.id,
        storagePath: root,
        grantedPermissions: grants,
        signal: controller.signal,
      });
      const registry = new ToolRegistry();
      for (const tool of contributions!.tools!)
        registry.register("workspace", tool);
      let approvals = 0;
      const executor = new ToolExecutor(
        registry,
        async (call) => {
          approvals++;
          await expect(readFile(join(root, "a.txt"))).rejects.toThrow();
          expect(call.input).toEqual({
            path: "a.txt",
            content: "one\ntwo\nthree",
          });
          expect(call.approvalPreview).toMatchObject({
            status: "preview",
            after: "one\ntwo\nthree",
          });
          if (decision === "conflict")
            await writeFile(join(root, "a.txt"), "external");
          if (decision === "cancel") controller.abort();
          return decision !== "deny";
        },
        grants,
      );
      const result = JSON.parse(
        await executor.execute(
          {
            id: "call",
            name: "filesystem_create",
            input: { path: "a.txt", content: "one\ntwo\nthree" },
          },
          {
            sessionId: "s",
            runId: "r",
            workspacePath: root,
            signal: controller.signal,
          },
        ),
      );
      expect(approvals).toBe(1);
      if (decision === "allow") {
        expect(result.status).toBe("applied");
        expect(await readFile(join(root, "a.txt"), "utf8")).toBe(
          "one\ntwo\nthree",
        );
      } else {
        expect(result.error).toBeTruthy();
        if (decision === "conflict")
          expect(await readFile(join(root, "a.txt"), "utf8")).toBe("external");
        else await expect(readFile(join(root, "a.txt"))).rejects.toThrow();
      }
      const properties =
        registry.get("filesystem_create")!.contribution.definition.inputSchema
          .properties;
      expect(properties).not.toHaveProperty("mode");
      expect(properties).not.toHaveProperty("previewId");
    } finally {
      controller.abort();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.each(["allow", "deny", "conflict", "cancel"])(
  "built filesystem copy previews both files before approval: %s",
  async (decision) => {
    const root = await mkdtemp(join(tmpdir(), "pal-prepared-copy-"));
    const controller = new AbortController();
    try {
      const plugin = await builtPlugin("filesystem");
      const grants = new Set<"pal.fs.read" | "pal.fs.write">([
        "pal.fs.read",
        "pal.fs.write",
      ]);
      const contributions = await plugin.module.activate({
        lifetime: new ResourceLifetime(),
        pluginId: plugin.source.manifest.id,
        storagePath: root,
        grantedPermissions: grants,
        signal: controller.signal,
      });
      const registry = new ToolRegistry();
      for (const tool of contributions!.tools!)
        registry.register("filesystem", tool);
      await writeFile(join(root, "source.txt"), "a\nb\nc\n");
      await writeFile(join(root, "target.txt"), "x\ny\n");
      const input = {
        path: "target.txt",
        sourceFilePath: "source.txt",
        sourceStartLine: 2,
        mode: "replace",
        targetLine: 1,
        targetEndLine: 1,
        deleteSource: true,
      };
      let approvals = 0;
      const executor = new ToolExecutor(
        registry,
        async (call) => {
          approvals++;
          expect(call.input).toEqual(input);
          expect(call.approvalPreview).toMatchObject({
            status: "preview",
            changes: [
              { path: "target.txt", after: "b\ny\n" },
              { path: "source.txt", after: "a\nc\n" },
            ],
          });
          expect(await readFile(join(root, "source.txt"), "utf8")).toBe(
            "a\nb\nc\n",
          );
          expect(await readFile(join(root, "target.txt"), "utf8")).toBe(
            "x\ny\n",
          );
          if (decision === "conflict")
            await writeFile(join(root, "source.txt"), "external");
          if (decision === "cancel") controller.abort();
          return decision !== "deny";
        },
        grants,
      );
      const result = JSON.parse(
        await executor.execute(
          { id: "copy", name: "filesystem_copy", input },
          {
            sessionId: "s",
            runId: "r",
            workspacePath: root,
            signal: controller.signal,
          },
        ),
      );
      expect(approvals).toBe(1);
      if (decision === "allow") {
        expect(result.status).toBe("applied");
        expect(await readFile(join(root, "source.txt"), "utf8")).toBe("a\nc\n");
        expect(await readFile(join(root, "target.txt"), "utf8")).toBe("b\ny\n");
      } else {
        expect(result.error).toBeTruthy();
        expect(await readFile(join(root, "source.txt"), "utf8")).toBe(
          decision === "conflict" ? "external" : "a\nb\nc\n",
        );
        expect(await readFile(join(root, "target.txt"), "utf8")).toBe("x\ny\n");
      }
    } finally {
      controller.abort();
      await rm(root, { recursive: true, force: true });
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
