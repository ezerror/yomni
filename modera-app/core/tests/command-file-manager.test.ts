import { FileCommandService } from "../apps/desktop/src/main/plugins/files/file-command-service";
import { PermissionRegistry } from "../packages/plugin-host/src/permission-registry";
import type { PluginRuntime } from "../packages/plugin-host/src/runtime";
import { expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import type { PluginModule } from "@modera/contracts";
import { CommandRegistry } from "../packages/plugin-host/src/command-registry";
import { unpackBundledPlugins } from "../apps/desktop/src/main/plugins/bundled-plugin-packages";

it("preserves file-manager resource previews but never reapplies them to a cross-plugin read", async () => {
  const packages = fileURLToPath(
    new URL("../plugin-packages/", import.meta.url),
  );
  const unpacked = await unpackBundledPlugins(
    packages,
    join(packages, "../../artifacts/bundled-plugins"),
    "0.1.2",
    ["modera.file-manager"],
  );
  const plugin = createRequire(import.meta.url)(
    join(unpacked, "file-manager/dist/index.cjs"),
  ) as PluginModule;
  const root = await mkdtemp(join(tmpdir(), "modera-command-path-"));
  const lifetime = new AbortController();
  try {
    await mkdir(join(root, "nested", "nested"), { recursive: true });
    await writeFile(join(root, "nested", "a.txt"), "intended file");
    await writeFile(join(root, "nested", "nested", "a.txt"), "different file");
    const contributions = await plugin.activate({
      pluginId: "modera.file-manager",
      signal: lifetime.signal,
    } as Parameters<PluginModule["activate"]>[0]);
    if (!contributions?.commands) throw new Error("Missing file commands");
    const registry = new CommandRegistry(() => true);
    const files = new FileCommandService(
      join(root, "grants.json"),
      () => "test",
    );
    await files.initialize();
    files.register({
      commands: registry,
      permissions: new PermissionRegistry(),
    } as PluginRuntime);
    registry.register(
      "modera.file-manager",
      contributions.commands,
      lifetime.signal,
    );
    registry.register(
      "review",
      [
        {
          id: "review.inspect",
          title: "Inspect",
          readOnly: true,
          requiredPermissions: ["workspace.read"],
          inputSchema: { type: "object" },
          run: (input, execution) =>
            execution.commands.execute("modera.file-manager.read", input),
        },
      ],
      lifetime.signal,
    );
    const context = {
      projectId: "p",
      sessionId: "s",
      workspacePath: root,
      runId: "ui",
      signal: lifetime.signal,
    };
    const request = {
      id: "modera.file-manager.panel",
      sessionId: "s",
      locale: "en",
      resource: JSON.stringify({ path: "nested" }),
    };
    // A local panel still reads relative to its directory reference.
    expect(
      await registry.executeBound(
        "modera.file-manager",
        "modera.file-manager.read",
        { path: "a.txt" },
        context,
        request,
        ["modera.file-manager.read"],
      ),
    ).toMatchObject({
      root: join(root, "nested"),
      result: { content: "intended file" },
    });
    // Menu consumers pass workspace-relative paths; never resolve nested twice.
    expect(
      await registry.executeBound(
        "review",
        "review.inspect",
        { path: "nested/a.txt" },
        context,
        request,
        ["review.inspect"],
      ),
    ).toMatchObject({ root, result: { content: "intended file" } });
    await rm(join(root, "nested", "nested", "a.txt"));
    expect(
      await registry.executeBound(
        "review",
        "review.inspect",
        { path: "nested/a.txt" },
        context,
        request,
        ["review.inspect"],
      ),
    ).toMatchObject({ result: { content: "intended file" } });
    // External read-only preview remains a local panel feature.
    const outside = join(root, "outside.txt");
    await writeFile(outside, "outside preview");
    const panel = contributions.ui![0]!;
    expect(
      await panel.render(
        { ...request, resource: JSON.stringify({ path: outside }) },
        { ...context, workspacePath: join(root, "nested") },
        {
          context: { ...context, workspacePath: join(root, "nested") },
          request: { ...request, resource: JSON.stringify({ path: outside }) },
          commands: {
            execute: (id, input) =>
              registry.executeBound(
                "modera.file-manager",
                id,
                input,
                { ...context, workspacePath: join(root, "nested") },
                { ...request, resource: JSON.stringify({ path: outside }) },
                [id],
              ),
          },
        },
      ),
    ).toMatchObject({
      data: { resourceFile: { content: "outside preview", external: true } },
    });
  } finally {
    lifetime.abort();
    // root is the exact directory returned by mkdtemp above.
    await rm(root, { recursive: true, force: true });
  }
});
