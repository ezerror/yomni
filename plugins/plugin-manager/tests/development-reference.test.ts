import { afterEach, expect, it, vi } from "vitest";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { developmentReference } from "../src/development-reference";
import { pluginCreator } from "../src/plugin-creator";
import type {
  PluginContext,
  ServiceCallContext,
  ToolContext,
} from "@yomni/contracts";
import type { PluginDevelopmentCatalog } from "@yomni/contracts/plugin-catalog";

const plugin = fileURLToPath(new URL("..", import.meta.url));
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (!relative(resolve(tmpdir()), root).startsWith("yomni-reference-"))
      throw new Error("Invalid fixture cleanup");
    await rm(root, { recursive: true, force: true });
  }
});
const empty: PluginDevelopmentCatalog = {
  services: [],
  slots: [],
  kinds: [],
  commands: [],
  permissions: [],
  plugins: [],
};

it("queries shipped type signatures and guides after relocating outside the source checkout", async () => {
  const resourcePath = await mkdtemp(join(tmpdir(), "yomni-reference-"));
  roots.push(resourcePath);
  await cp(join(plugin, "skills"), join(resourcePath, "skills"), {
    recursive: true,
  });
  const reference = developmentReference(resourcePath),
    live = vi.fn(async () => empty);
  const query = (value: Record<string, unknown>) =>
    reference.query(value, live) as Promise<any>;
  const directory = await query({});
  expect(directory.sections).toEqual(
    expect.arrayContaining([
      "slots",
      "services",
      "events",
      "permissions",
      "examples",
    ]),
  );
  const list = await query({ section: "types", query: "ProjectsClient" });
  expect(
    list.entries.some((entry: any) => entry.id === "types/plugin-sdk/projects"),
  ).toBe(true);
  const detail = await query({
    section: "types",
    id: "types/plugin-sdk/projects",
  });
  expect(detail.imports).toContain("@yomni/plugin-sdk/projects");
  expect(detail.content).toContain("rename(id: string, name: string");
  expect(detail.content).toContain("Promise<ProjectCatalogEvent>");
  expect(detail.content).not.toContain("this.operations.call");
  const browser = await query({
    section: "types",
    id: "types/plugin-sdk/frontend-entry",
  });
  expect(browser.conditions).toContainEqual({
    path: "@yomni/plugin-sdk",
    conditions: ["browser"],
  });
  const first = await query({ section: "types", limit: 1 });
  const second = await query({
    section: "types",
    limit: 1,
    offset: first.nextOffset,
  });
  expect(second.entries[0].id).not.toBe(first.entries[0].id);
  let content = "",
    offset = 0;
  while (true) {
    const page = await query({
      section: "types",
      id: "types/contracts/plugin-ui",
      offset,
    });
    content += page.content;
    if (page.nextOffset === null) break;
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  }
  expect(content).toBe(
    await readFile(
      join(
        resourcePath,
        "skills/plugin-development/api/contracts/plugin-ui.d.ts",
      ),
      "utf8",
    ),
  );
  expect(
    (await query({ section: "guides", id: "guides/events-and-lifecycle.md" }))
      .content,
  ).toContain("authorizationSignal");
  expect(live).not.toHaveBeenCalled();
});

it("distinguishes registered operations from inactive declarations and exposes event permissions", async () => {
  const reference = developmentReference(plugin);
  const live = vi.fn(
    async () =>
      ({
        ...empty,
        services: [
          {
            owner: "provider",
            name: "provider.data",
            contract: "test.data",
            apiVersion: 1,
            transport: "clone",
            available: true,
            methods: {
              save: {
                requiredPermissions: ["test.write"],
                stream: false,
                timeoutMs: 0,
              },
            },
            events: {
              changed: {
                requiredPermissions: ["test.observe"],
                completion: false,
                timeoutMs: 0,
              },
            },
          },
        ],
        plugins: [
          {
            id: "inactive",
            state: "inactive",
            enabled: false,
            provides: {
              "inactive.data": { contract: "test.offline", apiVersion: 1 },
            },
            declarations: {},
          },
        ],
      }) as PluginDevelopmentCatalog,
  );
  const result: any = await reference.query(
    { section: "services", id: "inactive.data" },
    live,
  );
  expect(result.entries[0]).toMatchObject({
    registered: false,
    available: false,
    methods: null,
    events: null,
  });
  const events: any = await reference.query(
    { section: "events", query: "changed" },
    live,
  );
  expect(events.entries[0]).toMatchObject({
    event: "changed",
    requiredPermissions: ["test.observe"],
  });
  await expect(
    reference.query({ section: "types", offset: -1 }, live),
  ).rejects.toThrow(/offset/);
});

it("exposes the same packaged reference through creator tool and versioned skill resources", async () => {
  const storagePath = await mkdtemp(join(tmpdir(), "yomni-reference-"));
  roots.push(storagePath);
  const signal = new AbortController().signal;
  const call = vi.fn(async () => empty);
  const host = {
    pluginId: "yomni.plugin-manager",
    resourcePath: plugin,
    storagePath,
    signal,
    services: { pluginCatalog: { call }, pluginManagement: { call } },
  } as unknown as PluginContext;
  const contributions = await pluginCreator(host);
  const tool = contributions.tools![0]!;
  const result: any = await tool.execute(
    { action: "reference", section: "examples", query: "project-data" },
    { sessionId: "s", runId: "r", signal } as ToolContext,
  );
  expect(result.entries[0].id).toBe("examples/project-data.ts");
  expect(call).not.toHaveBeenCalled();
  const source = contributions.services!["yomni.plugin-manager.skill-source"]!;
  const context = {
    signal,
    callerAuthority: {
      signal,
      available: () => true,
      grantedPermissions: ["yomni.storage.read"],
      readOnly: true,
    },
  } as unknown as ServiceCallContext;
  const catalog: any = await source.methods.catalog!.call({}, context);
  const request = { id: catalog.skills[0].id, revision: catalog.revision };
  const tree: any = await source.methods.resources!.call(request, context);
  expect(tree.entries).toContainEqual({
    path: "examples/project-data.ts",
    kind: "file",
  });
  const page: any = await source.methods.resource!.call(
    { ...request, path: "guides/permissions.md", offset: 0 },
    context,
  );
  expect(page.content).toContain("requiredPermissions");
  await expect(
    source.methods.resource!.call(
      { ...request, revision: "old", path: "guides/permissions.md", offset: 0 },
      context,
    ),
  ).rejects.toThrow(/changed/);
  await expect(
    source.methods.resource!.call(
      { ...request, path: "../outside", offset: 0 },
      context,
    ),
  ).rejects.toThrow(/relative/);
});

it("typechecks the shipped backend and browser examples against their public export conditions", () => {
  const examples = join(plugin, "skills/plugin-development/examples");
  for (const [files, customConditions] of [
    [["project-data.ts", "counter-service.ts", "data-slot.ts"], []],
    [["frontend-projects.ts"], ["browser"]],
  ] as const) {
    const program = ts.createProgram(
      files.map((file) => join(examples, file)),
      {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        customConditions: [...customConditions],
      },
    );
    const diagnostics = ts.getPreEmitDiagnostics(program);
    expect(
      diagnostics.map((d) =>
        ts.flattenDiagnosticMessageText(d.messageText, "\n"),
      ),
    ).toEqual([]);
  }
});
