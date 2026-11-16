import { ResourceLifetime } from "@yomni/plugin-host";
import { VisualizationDirectories } from "../src/source-directories";
import { DirectoryGrantsClient } from "@yomni/plugin-sdk/directory-grants";
import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { readPluginManifest } from "../../../packages/plugin-host/src/testing";
import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { activate } from "../src/index";
import type { PluginContext, ToolContext } from "@yomni/contracts";

it("uses bound history for branch tools and returns a separate editable source", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-visualize-tools-"));
  try {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    const lifetime = new ResourceLifetime(new AbortController().signal);
    const grant = {
      call: async () => ({ signal: lifetime.signal, release: () => {} }),
    };
    const ownDirectories = new VisualizationDirectories(
      join(root, "store/artifacts"),
      new DirectoryGrantsClient(grant as never),
      lifetime,
    );
    const parentDirectory = await ownDirectories.directory(
      { projectId: "p", sessionId: "parent" },
      lifetime.signal,
    );
    const source = join(parentDirectory.writablePath, "seasons.html");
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
      pluginId: "yomni.visualize",
      storagePath: join(root, "store"),
      resourcePath: join(import.meta.dirname, ".."),
      signal: context.signal,
      lifetime,
      services: { history: { call }, directoryGrants: grant },
    } as unknown as PluginContext;
    const manifest = readPluginManifest(new URL("..", import.meta.url));
    const provider = await toolProviderFixture(activate, host, manifest);
    const contributions = provider.contributions;
    const commands = new Map(
      contributions.commands!.map((command) => [command.id, command]),
    );
    const publication = (await provider.invoke(
      "ui_publish",
      { path: pathToFileURL(source).href },
      context,
    )) as {
      path: string;
    };
    published = publication.path;
    const branch = { ...context, sessionId: "branch", runId: "branch-run" };
    const result = (await provider.invoke(
      "ui_read",
      { path: published },
      branch,
    )) as {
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
      .get("yomni.visualize.state")!
      .run({ path: published, state: { modelContent: { day: 2 } } }, {
        context: branch,
      } as never);
    const parent = (await commands
      .get("yomni.visualize.open")!
      .run({ path: published }, { context } as never)) as { state: unknown };
    expect(parent.state).toBeNull();
    expect(call).toHaveBeenCalledOnce();
    const request = {
      id: manifest.skills![0]!.id,
      revision: "visualize-1",
      execution: { runId: branch.runId },
    };
    const skill = await provider.serviceCall(
      "yomni.skills.source",
      "read",
      request,
      branch,
    );
    expect(skill).toContain("/branch/sources/branch-run/<title>.html");
    const resources = (await provider.serviceCall(
      "yomni.skills.source",
      "resources",
      request,
      branch,
    )) as import("@yomni/contracts/skills").SkillResourceTree;
    expect(resources.entries).toContainEqual({
      path: "assets/tweak.js",
      kind: "file",
    });
    const page = (await provider.serviceCall(
      "yomni.skills.source",
      "resource",
      { ...request, path: "assets/tweak.js", offset: 0 },
      branch,
    )) as import("@yomni/contracts/skills").SkillResourcePage;
    expect(page.content).toBe(
      (
        await readFile(
          join(host.resourcePath!, "skills/visualize/assets/tweak.js"),
          "utf8",
        )
      ).slice(0, 16000),
    );
    await expect(
      provider.serviceCall(
        "yomni.skills.source",
        "read",
        { ...request, execution: undefined },
        branch,
      ),
    ).rejects.toThrow("active conversation run");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
