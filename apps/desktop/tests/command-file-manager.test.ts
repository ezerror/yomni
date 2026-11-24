import { namedUiOwner } from "./fixtures/named-ui-owner";
import { registerFileNavigation } from "../src/main/plugins/navigation/file-navigation-service";
import { FileCommandService } from "../src/main/plugins/files/file-command-service";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import { builtOwnerSource } from "../../../tools/test-fixtures/agent-tools-runtime";
import { expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("preserves file-manager resource previews but never reapplies them to a cross-plugin read", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-command-path-"));
  const lifetime = new AbortController();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  const files = new FileCommandService(join(root, "grants.json"), () => "test");
  try {
    await mkdir(join(root, "nested", "nested"), { recursive: true });
    await writeFile(join(root, "nested", "a.txt"), "intended file");
    await writeFile(join(root, "nested", "nested", "a.txt"), "different file");
    await files.initialize();
    files.register(runtime);
    registerFileNavigation(runtime);
    runtime.add(namedUiOwner("conversation-views"));
    runtime.add(builtOwnerSource("file-manager"));
    const declaration = {
      id: "example.review.inspect",
      title: "Inspect",
      readOnly: true,
      requiredPermissions: ["yomni.fs.read"],
      inputSchema: { type: "object" as const },
    };
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.review",
        name: "Review consumer",
        version: "1",
        apiVersion: 1,
        main: "test",
        permissions: ["yomni.fs.read"],
        declarations: {
          provides: { commands: [declaration] },
          consumes: {
            commands: [
              {
                id: "yomni.file-manager.read",
                reason: "Inspect workspace-relative files",
              },
            ],
          },
        },
      }),
      load: async () => ({
        activate: async () => ({
          commands: [
            {
              ...declaration,
              run: (input, execution) =>
                execution.command.execute("yomni.file-manager.read", input),
            },
          ],
        }),
      }),
    });
    await runtime.reconcile(
      new Set([
        "yomni.app-conversations",
        "yomni.file-manager",
        "example.review",
      ]),
    );
    expect(
      runtime.list().map((row) => ({ state: row.state, error: row.error })),
    ).toEqual([
      expect.objectContaining({ state: "active" }),
      expect.objectContaining({ state: "active" }),
      expect.objectContaining({ state: "active" }),
    ]);
    const registry = runtime.commands;
    const context = {
      projectId: "p",
      sessionId: "s",
      workspacePath: root,
      runId: "ui",
      signal: lifetime.signal,
    };
    const request = {
      id: "yomni.file-manager.panel",
      sessionId: "s",
      locale: "en",
      resource: JSON.stringify({ path: "nested" }),
    };
    // A local panel still reads relative to its directory reference.
    expect(
      await registry.executeBound(
        "yomni.file-manager",
        "yomni.file-manager.read",
        { path: "a.txt" },
        context,
        request,
        ["yomni.file-manager.read"],
      ),
    ).toMatchObject({
      root: join(root, "nested"),
      result: { content: "intended file" },
    });
    // Menu consumers pass workspace-relative paths; never resolve nested twice.
    expect(
      await registry.executeBound(
        "example.review",
        "example.review.inspect",
        { path: "nested/a.txt" },
        context,
        request,
        ["example.review.inspect"],
      ),
    ).toMatchObject({ root, result: { content: "intended file" } });
    await rm(join(root, "nested", "nested", "a.txt"));
    expect(
      await registry.executeBound(
        "example.review",
        "example.review.inspect",
        { path: "nested/a.txt" },
        context,
        request,
        ["example.review.inspect"],
      ),
    ).toMatchObject({ result: { content: "intended file" } });
    // External read-only preview remains a local panel feature.
    const outside = join(root, "outside.txt");
    await writeFile(outside, "outside preview");
    expect(
      await runtime.ui.request(
        { ...request, resource: JSON.stringify({ path: outside }) },
        { ...context, workspacePath: join(root, "nested") },
      ),
    ).toMatchObject({
      data: { resourceFile: { content: "outside preview", external: true } },
    });
  } finally {
    lifetime.abort();
    await runtime.close();
    files.dispose();
    // root is the exact directory returned by mkdtemp above.
    await rm(root, { recursive: true, force: true });
  }
});
