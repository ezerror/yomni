import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { activate } from "../src/index";
import type { PluginContext, ToolContext } from "@anypal/contracts";

it("uses bound history for branch tools and returns a separate editable source", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-visualize-tools-"));
  try {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    const artifact = (session: string) => {
      const path = join(root, "store/artifacts/2026/10/27", session);
      return { path, writablePath: join(path, "sources") };
    };
    await mkdir(artifact("parent").writablePath, { recursive: true });
    const source = join(artifact("parent").writablePath, "seasons.html");
    await writeFile(source, "<p>Spring</p>");
    const context: ToolContext = {
      projectId: "p",
      sessionId: "parent",
      runId: "run",
      workspacePath: workspace,
      signal: new AbortController().signal,
    };
    let published = "";
    const call = vi.fn(async (operation, input, scope) => {
      expect(operation).toBe("inheritedOrigins");
      expect(input).toEqual({
        sessionId: "branch",
        text: JSON.stringify(published).slice(1, -1),
      });
      expect(scope.projectId).toBe("p");
      expect(scope.sessionId).toBe("branch");
      return { sessionIds: ["parent"] };
    });
    const host = {
      pluginId: "pal.visualize",
      storagePath: join(root, "store"),
      resourcePath: join(import.meta.dirname, ".."),
      signal: context.signal,
      services: { history: { call } },
      artifactDirectories: {
        directory: async (context: ToolContext) => artifact(context.sessionId),
      },
    } as unknown as PluginContext;
    const contributions = (await activate(host))!;
    const tools = new Map(
      contributions.tools!.map((tool) => [tool.definition.id, tool]),
    );
    const commands = new Map(
      contributions.commands!.map((command) => [command.id, command]),
    );
    const publication = (await tools
      .get("ui_publish")!
      .execute({ path: pathToFileURL(source).href }, context)) as {
      path: string;
    };
    published = publication.path;
    const branch = { ...context, sessionId: "branch", runId: "branch-run" };
    const result = (await tools
      .get("ui_read")!
      .execute({ path: published }, branch)) as {
      path: string;
      sourcePath: string;
      html: string;
      createSource?: boolean;
    };
    expect(result.path).not.toBe(published);
    expect(result.html).toBe("<p>Spring</p>");
    expect(result.createSource).toBe(true);
    expect(result.sourcePath).toContain("/branch/sources/branch-run/");
    expect(await readFile(source, "utf8")).toBe("<p>Spring</p>");
    await commands
      .get("pal.visualize.state")!
      .run({ path: published, state: { modelContent: { day: 2 } } }, {
        context: branch,
      } as never);
    const parent = (await commands
      .get("pal.visualize.open")!
      .run({ path: published }, { context } as never)) as { state: unknown };
    expect(parent.state).toBeNull();
    expect(call).toHaveBeenCalledOnce();
    const skill = await contributions.skills![0]!.read!(branch);
    expect(skill).toContain("/branch/sources/branch-run/<title>.html");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
