import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { crc32 } from "node:zlib";
import {
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
  type PluginSource,
} from "@yomni/plugin-host";
import type {
  PluginContext,
  PluginManifest,
  PluginModule,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import { SkillsClient } from "@yomni/plugin-sdk/skills";
import {
  createSkillSource,
  createSkillValidator,
} from "@yomni/plugin-sdk/skill-source";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { AgentSupportClient } from "@yomni/plugin-sdk/agent-support";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";

const require = createRequire(import.meta.url),
  plugins = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const closes: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});
async function built(name: string): Promise<PluginSource> {
  const root = join(plugins, name),
    pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")),
    manifest = JSON.parse(
      await readFile(join(root, "yomni-manifest.json"), "utf8"),
    );
  return {
    manifest: parsePluginPackage(pkg, manifest).manifest,
    load: async () => {
      const path = require.resolve(join(root, "dist/index.cjs"));
      delete require.cache[path];
      return require(path) as PluginModule;
    },
  };
}
const bare = (id: string): PluginManifest => ({
  apiVersion: 1,
  id,
  name: id,
  version: "1.0.0",
  main: "test",
  permissions: [],
  declarations: {},
});
async function fixture(
  options: {
    root?: string;
    sources?: readonly PluginSource[];
    extra?: readonly string[];
    lazy?: readonly string[];
    permissions?: readonly string[];
  } = {},
) {
  const root =
      options.root ?? (await mkdtemp(join(tmpdir(), "yomni-skills-owner-"))),
    enabled = new Set<string>();
  vi.spyOn(require("node:os"), "homedir").mockReturnValue(root);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  closes.push(async () => {
    await runtime.close();
    if (options.root) return;
    const rel = relative(tmpdir(), root);
    if (!rel || rel.startsWith("..") || isAbsolute(rel))
      throw new Error("Unexpected fixture cleanup path");
    await rm(root, { recursive: true, force: true });
  });
  for (const name of ["skills", ...(options.extra ?? [])]) {
    const source = await built(name);
    runtime.add(source);
    enabled.add(source.manifest.id);
  }
  for (const source of options.sources ?? []) {
    runtime.add(source);
    enabled.add(source.manifest.id);
  }
  let client!: SkillsClient,
    host!: PluginContext,
    handles!: Readonly<Record<string, ServiceHandle>>;
  const consumes: Record<
    string,
    {
      contract: string;
      apiVersion: number;
      autoBind: true;
      transport?: "reference";
    }
  > = {
    catalog: {
      contract: "yomni.skills.catalog",
      apiVersion: 1,
      autoBind: true,
    },
    instructions: {
      contract: "yomni.skills.instructions",
      apiVersion: 1,
      autoBind: true,
    },
    management: {
      contract: "yomni.skills.management",
      apiVersion: 1,
      autoBind: true,
    },
  };
  if (options.extra?.includes("workspaces")) {
    consumes.resources = {
      contract: "yomni.workspaces.resources",
      apiVersion: 1,
      autoBind: true,
    };
    consumes.leases = {
      contract: "yomni.workspaces.leases",
      apiVersion: 1,
      transport: "reference",
      autoBind: true,
    };
  }
  if (options.extra?.includes("agent-tools")) {
    consumes.toolsCatalog = {
      contract: "yomni.agent-tools.catalog",
      apiVersion: 1,
      autoBind: true,
    };
    consumes.tools = {
      contract: "yomni.agent-tools.execution",
      apiVersion: 1,
      transport: "reference",
      autoBind: true,
    };
    consumes.toolsManagement = {
      contract: "yomni.agent-tools.management",
      apiVersion: 1,
      autoBind: true,
    };
  }
  if (options.extra?.includes("agent-support"))
    consumes.prompts = {
      contract: "yomni.agent-support.prompts",
      apiVersion: 1,
      autoBind: true,
    };
  if (options.extra?.includes("conversation-workflow")) {
    consumes.workflowQuery = {
      contract: "yomni.conversations.workflow.query",
      apiVersion: 1,
      autoBind: true,
    };
    consumes.workflowWrite = {
      contract: "yomni.conversations.workflow.write",
      apiVersion: 1,
      autoBind: true,
    };
  }
  const permissions = options.permissions ?? [
    "yomni.skills.read",
    "yomni.skills.manage",
    "yomni.storage.read",
    "yomni.storage.write",
    "yomni.fs.read",
    "yomni.fs.write",
    "yomni.workspace-resources.manage",
    "yomni.workspace-resources.use",
    "yomni.agent-tools.execute",
    "yomni.agent-tools.read",
    "yomni.agent-tools.manage",
    "yomni.agent-support.read",
    "yomni.conversation-workflow.read",
    "yomni.conversation-workflow.write",
  ];
  const optionalPermissions = permissions.filter(
    (id) =>
      ![
        "yomni.skills.read",
        "yomni.skills.manage",
        "yomni.storage.read",
        "yomni.storage.write",
        "yomni.fs.read",
        "yomni.fs.write",
      ].includes(id),
  );
  runtime.add({
    manifest: parsePluginManifest({
      ...bare("test.consumer"),
      permissions,
      optionalPermissions,
      consumes,
    }),
    load: async () => ({
      activate: async (context) => {
        host = context;
        handles = context.services!;
        client = new SkillsClient({
          catalog: handles.catalog!,
          instructions: handles.instructions!,
          management: handles.management!,
        });
      },
    }),
  });
  enabled.add("test.consumer");
  const startup = new Set(
    [...enabled].filter((id) => !options.lazy?.includes(id)),
  );
  await runtime.reconcile(enabled, {}, startup);
  expect(
    runtime
      .list()
      .filter(
        (entry) => startup.has(entry.manifest.id) && entry.state !== "active",
      )
      .map((entry) => [entry.manifest.id, entry.error]),
  ).toEqual([]);
  return { root, runtime, enabled, client, host, handles };
}
async function skill(
  root: string,
  name: string,
  body = "Complete this task using the skill.",
) {
  const path = join(root, name);
  await mkdir(path, { recursive: true });
  await writeFile(
    join(path, "SKILL.md"),
    `---\nname: ${name}\ndescription: Instructions for ${name}\nallowed-tools: [read_file]\n---\n${body}\n`,
  );
  return path;
}

it("discovers standard user CLI roots lazily, including directories created after activation", async () => {
  const h = await fixture();
  expect(await h.client.list()).toEqual([]);
  await skill(join(h.root, ".agents", "skills"), "from-agents", "AGENTS ROOT");
  await skill(join(h.root, ".yomni", "skills"), "from-yomni", "Yomni ROOT");
  const entries = await h.client.list();
  expect(entries.map((entry) => entry.invocationId).sort()).toEqual([
    "from-agents",
    "from-yomni",
  ]);
  expect(await h.client.read("from-agents")).toContain("AGENTS ROOT");
  expect(await h.client.read("from-yomni")).toContain("Yomni ROOT");
});

it("owns local discovery and inherited switches without projects, tools or a host skill registry", async () => {
  const h = await fixture(),
    directory = await skill(join(h.root, "explicit"), "pdf", "PRIVATE BODY");
  await h.client.addRoot(dirname(directory));
  const entries = await h.client.list(),
    entry = entries[0]!;
  expect(entries).toHaveLength(1);
  expect(JSON.stringify(entries)).not.toContain("PRIVATE BODY");
  expect(await h.client.read(entry.id, entry.revision)).toContain(
    "PRIVATE BODY",
  );
  await h.client.setEnabled([entry.id], false);
  const session = h.client.withScope({ sessionId: "projectless-session" });
  expect((await session.list())[0]).toMatchObject({
    enabled: false,
    scopeSource: "global",
    scopeOverride: null,
  });
  await session.setEnabled([entry.id], true, {
    sessionId: "projectless-session",
  });
  expect((await session.list())[0]).toMatchObject({
    enabled: true,
    scopeSource: "overlay",
    scopeOverride: true,
  });
  await expect(session.setEnabled([entry.id], true, {})).rejects.toThrow(
    /scope/,
  );
  await session.setEnabled([entry.id], null, {
    sessionId: "projectless-session",
  });
  expect((await session.list())[0]?.enabled).toBe(false);
});

it("discovers a leased unbound workspace and keeps a disabled override from falling back globally", async () => {
  const h = await fixture({ extra: ["workspaces"] }),
    global = await skill(join(h.root, "global"), "pdf", "GLOBAL");
  await h.client.addRoot(dirname(global));
  const resources = new WorkspaceResourceClient(
      h.handles.resources!,
      h.handles.leases!,
    ),
    workspace = await resources.allocate();
  await skill(join(workspace.path, ".agents/skills"), "pdf", "WORKSPACE");
  const client = h.client.withScope({ sessionId: "unbound" }),
    discovery = { workspaceResource: workspace.id },
    list = await client.list(discovery);
  expect(list).toHaveLength(2);
  const local = list.find((entry) => entry.origin === "workspace")!;
  expect(list.find((entry) => entry.origin === "global")).toMatchObject({
    enabled: false,
    shadowed: true,
  });
  expect(await client.read("pdf", undefined, discovery)).toContain("WORKSPACE");
  await client.setEnabled([local.id], false, { sessionId: "unbound" });
  await expect(client.read("pdf", undefined, discovery)).rejects.toThrow(
    /unavailable/,
  );
  expect(await resources.busy(workspace.id)).toMatchObject({
    busy: false,
    leases: 0,
  });
});

it("advertises a static source without executing it, then reads through one demanded clone service", async () => {
  let loads = 0,
    reads = 0;
  let execution:
    | import("@yomni/contracts/skills").SkillExecutionContext
    | undefined;
  const metadata = {
    id: "example.skills.pdf",
    invocationId: "pdf",
    name: "PDF",
    description: "Process PDF documents",
  };
  const source: PluginSource = {
    manifest: parsePluginManifest({
      ...bare("example.skills"),
      permissions: ["yomni.storage.read"],
      skills: [metadata],
      provides: {
        "example.skills.skills": {
          contract: "yomni.skills.source",
          apiVersion: 1,
        },
      },
    }),
    load: async () => {
      loads++;
      return {
        activate: async (host) => ({
          services: {
            "example.skills.skills": createSkillSource(
              host,
              [
                {
                  ...metadata,
                  read: async (_scope, invoked) => {
                    execution = invoked;
                    reads++;
                    return "SOURCE BODY";
                  },
                },
              ],
              "v1",
            ),
          },
        }),
      };
    },
  };
  const h = await fixture({ sources: [source], lazy: ["example.skills"] });
  const list = await h.client.list();
  expect(loads).toBe(0);
  expect(reads).toBe(0);
  expect(list[0]?.id).toBe(metadata.id);
  expect(await h.client.read(metadata.id)).toBe("SOURCE BODY");
  expect(loads).toBe(1);
  expect(reads).toBe(1);
  expect(
    await h.client.read(metadata.id, undefined, {}, { runId: "actual-run-7" }),
  ).toBe("SOURCE BODY");
  expect(execution).toEqual({ runId: "actual-run-7" });
  await expect(
    h.client.read(metadata.id, undefined, {}, { runId: "../escape" }),
  ).rejects.toThrow();
  expect(reads).toBe(2);
  h.enabled.delete("example.skills");
  await h.runtime.reconcile(h.enabled);
  await expect(h.client.read(metadata.id)).rejects.toThrow(/unavailable/);
});

it("rejects source replacement and validation changes while a lazy body is being read", async () => {
  let entered!: () => void,
    resume!: () => void,
    valid = true;
  const waiting = new Promise<void>((done) => {
      entered = done;
    }),
    blocked = new Promise<void>((done) => {
      resume = done;
    });
  const metadata = {
    id: "example.skills.pdf",
    invocationId: "pdf",
    name: "PDF",
    description: "Process PDF documents",
  };
  const source: PluginSource = {
    manifest: parsePluginManifest({
      ...bare("example.skills"),
      permissions: ["yomni.storage.read"],
      skills: [metadata],
      provides: {
        "example.skills.skills": {
          contract: "yomni.skills.source",
          apiVersion: 1,
        },
      },
    }),
    load: async () => ({
      activate: async (host) => ({
        services: {
          "example.skills.skills": createSkillSource(
            host,
            [
              {
                ...metadata,
                validate: async () => valid,
                read: async () => {
                  entered();
                  await blocked;
                  return "WITHDRAWN BODY";
                },
              },
            ],
            "v1",
          ),
        },
      }),
    }),
  };
  const h = await fixture({ sources: [source] }),
    result = h.client.read(metadata.id);
  await waiting;
  valid = false;
  resume();
  await expect(result).rejects.toThrow(/changed|stale/);
  const old = h.handles.instructions!;
  await h.runtime.close();
  await expect(old.call("read", { id: metadata.id })).rejects.toThrow();
});

it("rejects stale local instructions and resource traversal while retaining bounded resource reads", async () => {
  const h = await fixture(),
    directory = await skill(join(h.root, "local"), "pdf");
  await writeFile(join(directory, "notes.txt"), "a".repeat(17000));
  await h.client.addRoot(dirname(directory));
  const entry = (await h.client.list())[0]!,
    page = await h.client.resource(entry.id, "notes.txt");
  expect(page.content).toHaveLength(16000);
  expect(page.nextOffset).toBe(16000);
  expect(
    (await h.client.resource(entry.id, "notes.txt", page.nextOffset!)).content,
  ).toHaveLength(1000);
  await expect(h.client.resource(entry.id, "../outside.txt")).rejects.toThrow(
    /relative/,
  );
  await writeFile(join(directory, "SKILL.md"), "Changed after catalog");
  await expect(h.client.read(entry.id, entry.revision)).rejects.toThrow(
    /changed/,
  );
});

it("installs reviewed immutable bytes atomically and persists its own registration and disabled switch", async () => {
  const h = await fixture(),
    source = await skill(join(h.root, "package"), "pdf", "REVIEWED");
  await mkdir(join(source, "references"));
  await writeFile(join(source, "references", "layout.md"), "Layout reference");
  const reviewedMarkdown = await readFile(join(source, "SKILL.md"), "utf8");
  const resolution = await h.client.resolve({ source }),
    plan = resolution.plans![0]!;
  expect(await h.client.preview(plan.id)).toEqual(plan);
  expect(await h.client.preview(plan.id, true)).toEqual({
    ...plan,
    contents: {
      files: ["SKILL.md", "references/layout.md"],
      skillMarkdown: reviewedMarkdown,
    },
  });
  expect(await h.client.list()).toEqual([]);
  await writeFile(join(source, "SKILL.md"), "Changed source after review");
  const iconUrl = "https://images.example.test/pdf.png";
  const result = await h.client.install(plan.id, {
    activation: "disabled",
    iconUrl,
  });
  expect(result.status).toBe("installed");
  expect(result.hash).toBe(plan.hash);
  expect((await h.client.list())[0]).toMatchObject({
    id: result.skillId,
    enabled: false,
    installSource: source,
    iconUrl,
  });
  await h.client.setEnabled([result.skillId], true);
  expect(await h.client.read(result.skillId)).toContain("REVIEWED");
  await h.runtime.close();
  const reopened = await fixture({ root: h.root });
  expect((await reopened.client.list())[0]?.installSource).toBe(source);
  expect((await reopened.client.list())[0]?.iconUrl).toBe(iconUrl);
  expect(await reopened.client.read(result.skillId)).toContain("REVIEWED");
});

const skillHubPermissions = [
  "yomni.skills.read",
  "yomni.skills.manage",
  "yomni.storage.read",
  "yomni.storage.write",
  "yomni.fs.read",
  "yomni.fs.write",
  "yomni.network.fetch",
];

function rootSkillZip(markdown: string) {
  const name = Buffer.from("SKILL.md");
  const contents = Buffer.from(markdown);
  const checksum = crc32(contents);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(contents.length, 18);
  local.writeUInt32LE(contents.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(contents.length, 20);
  central.writeUInt32LE(contents.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + contents.length, 16);
  return new Uint8Array(
    Buffer.concat([local, name, contents, central, name, end]),
  );
}

function mockSkillHubDownloads(markdownBySource: ReadonlyMap<string, string>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const markdown = markdownBySource.get(String(url));
    if (markdown === undefined)
      throw new Error(`Unexpected fixture download: ${url}`);
    return new Response(rootSkillZip(markdown));
  });
}

it("installs independent root-level SkillHub ZIPs and reuses the same source after restart", async () => {
  const h = await fixture({ permissions: skillHubPermissions });
  const source = "https://api.skillhub.cn/api/v1/download?slug=review";
  const firstSource = source + "&namespace=team-a";
  const secondSource = source + "&namespace=team-b";
  const markdown = (body: string) =>
    `---\nname: review\ndescription: Review changes\n---\n${body}\n`;
  const reviewed = markdown("REVIEWED FIRST PACKAGE");
  const downloads = new Map([
    [firstSource, reviewed],
    [secondSource, markdown("INDEPENDENT SECOND PACKAGE")],
  ]);
  const fetch = mockSkillHubDownloads(downloads);
  const firstPlan = (await h.client.resolve({ source: firstSource }))
    .plans![0]!;
  expect((await h.client.preview(firstPlan.id, true)).contents).toEqual({
    files: ["SKILL.md"],
    skillMarkdown: reviewed,
  });
  expect(await h.client.list()).toEqual([]);
  downloads.set(firstSource, markdown("REPLACED AFTER PREVIEW"));
  const first = await h.client.install(firstPlan.id, {
    activation: "disabled",
  });
  expect(first).toMatchObject({ status: "installed", hash: firstPlan.hash });
  expect(fetch).toHaveBeenCalledTimes(1);
  const secondPlan = (await h.client.resolve({ source: secondSource }))
    .plans![0]!;
  const second = await h.client.install(secondPlan.id, {
    activation: "disabled",
  });
  expect(second).toMatchObject({ status: "installed", hash: secondPlan.hash });
  expect(second.skillId).not.toBe(first.skillId);
  const installed = await h.client.list();
  expect(installed).toHaveLength(2);
  expect(installed).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: first.skillId,
        installSource: firstSource,
        enabled: false,
      }),
      expect.objectContaining({
        id: second.skillId,
        installSource: secondSource,
        enabled: false,
      }),
    ]),
  );
  expect(installed[0]!.invocationId).not.toBe(installed[1]!.invocationId);
  await h.runtime.close();

  const reopened = await fixture({
    root: h.root,
    permissions: skillHubPermissions,
  });
  expect(await reopened.client.list()).toHaveLength(2);
  downloads.set(firstSource, reviewed);
  const repeat = (await reopened.client.resolve({ source: firstSource }))
    .plans![0]!;
  expect(
    await reopened.client.install(repeat.id, { activation: "disabled" }),
  ).toEqual({ ...first, status: "already_installed" });
  expect(await reopened.client.list()).toHaveLength(2);
  await reopened.client.setEnabled([first.skillId, second.skillId], true);
  expect(await reopened.client.read(first.skillId)).toBe(
    "REVIEWED FIRST PACKAGE\n",
  );
  expect(await reopened.client.read(second.skillId)).toBe(
    "INDEPENDENT SECOND PACKAGE\n",
  );
});

it("reuses an existing SkillHub unpacked installation and keeps a different root ZIP separate", async () => {
  const h = await fixture({ permissions: skillHubPermissions });
  const source =
    "https://api.skillhub.cn/api/v1/download?slug=legacy&namespace=team-a";
  const reorderedSource =
    "https://api.skillhub.cn/api/v1/download?namespace=team-a&slug=legacy";
  const other =
    "https://api.skillhub.cn/api/v1/download?slug=independent&namespace=team-b";
  const local = await skill(
    join(h.root, "package"),
    "unpacked",
    "LEGACY INSTRUCTIONS",
  );
  const legacyMarkdown = await readFile(join(local, "SKILL.md"), "utf8");
  const legacyPlan = (await h.client.resolve({ source: local })).plans![0]!;
  const legacy = await h.client.install(legacyPlan.id, {
    activation: "enable",
    iconUrl: "https://images.example.test/legacy.png",
  });
  expect(legacyPlan.invocationId).toBe("unpacked");
  await h.runtime.close();
  const catalog = join(h.root, "yomni.skills", "catalog.json");
  const state = JSON.parse(await readFile(catalog, "utf8"));
  state.installed[0].source = source;
  await writeFile(catalog, JSON.stringify(state));

  const reopened = await fixture({
    root: h.root,
    permissions: skillHubPermissions,
  });
  expect(await reopened.client.list()).toEqual([
    expect.objectContaining({
      id: legacy.skillId,
      invocationId: "unpacked",
      installSource: source,
      enabled: true,
    }),
  ]);
  mockSkillHubDownloads(
    new Map([
      [reorderedSource, legacyMarkdown],
      [
        other,
        "---\nname: independent\ndescription: Independent package\n---\nSECOND INSTRUCTIONS\n",
      ],
    ]),
  );
  const repeat = (await reopened.client.resolve({ source: reorderedSource }))
    .plans![0]!;
  expect(await reopened.client.install(repeat.id)).toEqual({
    ...legacy,
    status: "already_installed",
  });
  const otherPlan = (await reopened.client.resolve({ source: other }))
    .plans![0]!;
  const independent = await reopened.client.install(otherPlan.id, {
    activation: "disabled",
  });
  expect(independent).toMatchObject({ status: "installed" });
  expect(independent.skillId).not.toBe(legacy.skillId);
  expect(await reopened.client.read(legacy.skillId)).toBe(
    "LEGACY INSTRUCTIONS\n",
  );
  expect(
    await readFile(
      join(h.root, "yomni.skills", "skills", "unpacked", "SKILL.md"),
      "utf8",
    ),
  ).toBe(legacyMarkdown);
  await reopened.runtime.close();

  const restarted = await fixture({
    root: h.root,
    permissions: skillHubPermissions,
  });
  expect(await restarted.client.list()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: legacy.skillId,
        invocationId: "unpacked",
        installSource: source,
        enabled: true,
        iconUrl: "https://images.example.test/legacy.png",
      }),
      expect.objectContaining({
        id: independent.skillId,
        installSource: other,
        enabled: false,
      }),
    ]),
  );
  expect(await restarted.client.read(legacy.skillId)).toBe(
    "LEGACY INSTRUCTIONS\n",
  );
});

it("requires a fresh preview after an install plan expires", async () => {
  const h = await fixture(),
    sourceRoot = join(h.root, "package"),
    source = await skill(sourceRoot, "pdf", "FIRST VERSION");
  const old = (await h.client.resolve({ source })).plans![0]!;
  expect(
    (await h.client.preview(old.id, true)).contents?.skillMarkdown,
  ).toContain("FIRST VERSION");

  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
  try {
    await expect(h.client.preview(old.id, true)).rejects.toThrow(/expired/);
    await expect(h.client.install(old.id)).rejects.toThrow(/expired/);
    expect(await h.client.list()).toEqual([]);
    await skill(sourceRoot, "pdf", "SECOND VERSION");

    const fresh = (await h.client.resolve({ source })).plans![0]!;
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.hash).not.toBe(old.hash);
    expect(
      (await h.client.preview(fresh.id, true)).contents?.skillMarkdown,
    ).toContain("SECOND VERSION");
    expect(
      (await h.client.install(fresh.id, { activation: "disabled" })).hash,
    ).toBe(fresh.hash);
  } finally {
    clock.mockRestore();
  }
});

it("restores legacy market artwork by exact source, preserves activation, and retains it after restarting offline", async () => {
  const permissions = [
    "yomni.skills.read",
    "yomni.skills.manage",
    "yomni.storage.read",
    "yomni.storage.write",
    "yomni.fs.read",
    "yomni.fs.write",
    "yomni.network.fetch",
  ];
  const h = await fixture({ permissions });
  for (const name of ["web", "design"]) {
    const source = await skill(join(h.root, name), name, "KEEP INSTRUCTIONS");
    const plan = (await h.client.resolve({ source })).plans![0]!;
    await h.client.install(plan.id, { activation: "disabled" });
  }
  await h.runtime.close();
  const catalogFile = join(h.root, "yomni.skills", "catalog.json");
  const state = JSON.parse(await readFile(catalogFile, "utf8"));
  state.installed[0].source = "example/skills@web";
  state.installed[1].source =
    "https://api.skillhub.cn/api/v1/download?slug=design&namespace=team-a";
  await writeFile(catalogFile, JSON.stringify(state));
  const reopened = await fixture({ root: h.root, permissions });
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      code: 0,
      data: {
        total: 2,
        skills: [
          {
            slug: "design",
            name: "Same name",
            namespace: { handle: "team-b", publicSlug: "design" },
            iconUrl: "https://images.example.test/wrong.png",
          },
          {
            slug: "design",
            name: "Same name",
            namespace: { handle: "team-a", publicSlug: "design" },
            iconUrl: "https://images.example.test/right.png",
          },
        ],
      },
    }),
  );
  const original = await reopened.client.list();
  expect(original.find((item) => item.invocationId === "web")?.iconUrl).toBe(
    "https://github.com/example.png?size=80",
  );
  expect(fetch).not.toHaveBeenCalled();
  await expect(
    reopened.host.withCallPolicy!(
      { permissionBudget: ["yomni.skills.read"] },
      () => reopened.client.refresh({ marketMetadata: true }),
    ),
  ).rejects.toThrow(/permission|Permission|authorized/);
  expect(fetch).not.toHaveBeenCalled();
  await expect(
    reopened.host.withCallPolicy!({ readOnly: true }, () =>
      reopened.client.refresh({ marketMetadata: true }),
    ),
  ).rejects.toThrow(/read.only|permission|Permission|authorized/);
  fetch.mockRejectedValueOnce(new Error("offline"));
  expect(
    (await reopened.client.refresh({ marketMetadata: true })).find(
      (item) => item.invocationId === "design",
    ),
  ).toMatchObject({ scopeEnabled: false });
  const restored = await reopened.client.refresh({ marketMetadata: true });
  expect(restored.find((item) => item.invocationId === "design")).toMatchObject(
    { iconUrl: "https://images.example.test/right.png", scopeEnabled: false },
  );
  expect(fetch).toHaveBeenCalledTimes(2);
  await reopened.runtime.close();
  fetch.mockRejectedValue(new Error("offline"));
  const offline = await fixture({ root: h.root, permissions });
  expect(
    (await offline.client.refresh({ marketMetadata: true })).find(
      (item) => item.invocationId === "design",
    )?.iconUrl,
  ).toBe("https://images.example.test/right.png");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("rejects altered staging and never overwrites a different installed package", async () => {
  const h = await fixture(),
    source = await skill(join(h.root, "source"), "pdf", "ORIGINAL");
  const plan = (await h.client.resolve({ source })).plans![0]!;
  await writeFile(
    join(h.root, "yomni.skills/staging", plan.id, "SKILL.md"),
    "Tampered",
  );
  await expect(h.client.install(plan.id)).rejects.toThrow(/changed/);
  expect(await h.client.list()).toEqual([]);
  const fresh = (await h.client.resolve({ source })).plans![0]!;
  const installed = await h.client.install(fresh.id);
  await writeFile(join(source, "SKILL.md"), "Different contents");
  const changed = (await h.client.resolve({ source })).plans![0]!;
  await expect(h.client.install(changed.id)).rejects.toThrow(/different skill/);
  expect(await h.client.read(installed.skillId)).toContain("ORIGINAL");
});

it("installs projectless session skills only in their registered workspace and scope", async () => {
  const h = await fixture({ extra: ["workspaces"] }),
    source = await skill(join(h.root, "source"), "pdf"),
    resources = new WorkspaceResourceClient(
      h.handles.resources!,
      h.handles.leases!,
    ),
    workspace = await resources.allocate();
  const client = h.client.withScope({ sessionId: "one" }),
    plan = (await client.resolve({ source })).plans![0]!;
  await client.install(plan.id, { workspaceResource: workspace.id });
  expect(
    (await client.list({ workspaceResource: workspace.id })).filter(
      (entry) => entry.enabled,
    ),
  ).toHaveLength(1);
  expect(
    await h.client
      .withScope({ sessionId: "two" })
      .list({ workspaceResource: workspace.id }),
  ).toEqual([]);
  expect(await resources.busy(workspace.id)).toMatchObject({ leases: 0 });
});

it("uses ordinary tools and prompt providers in the plain kernel without host registries", async () => {
  const h = await fixture({ extra: ["agent-tools", "agent-support"] }),
    directory = await skill(
      join(h.root, "explicit"),
      "pdf",
      "TASK INSTRUCTIONS",
    );
  await h.client.addRoot(dirname(directory));
  const entry = (await h.client.list())[0]!,
    tools = new AgentToolsClient({
      execution: h.handles.tools!,
      management: h.handles.toolsManagement!,
    });
  await tools.setApprovalMode("smart");
  const context = {
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
  };
  const executor = await tools.openExecutor(context);
  try {
    expect(executor.catalog().map((tool) => tool.id)).toContain(
      "skill_execute",
    );
    const result = await executor.execute(
      { id: "call", name: "skill_execute", input: { skill: entry.id } },
      context,
    );
    expect(result).toContain("TASK INSTRUCTIONS");
    expect(result).toContain("Skills do not grant permissions");
  } finally {
    await executor.close();
  }
  const prompts = await new AgentSupportClient(
    { prompts: h.handles.prompts! },
    { sessionId: context.sessionId },
  ).collectPromptSections({
    sessionId: context.sessionId,
    runId: context.runId,
    availableToolIds: ["skill_execute"],
  });
  expect(prompts[0]?.text).toContain(entry.id);
  expect(prompts[0]?.text).not.toContain("TASK INSTRUCTIONS");
});

it("requires approval through the normal executor before loading remote content or reading its resources", async () => {
  let version = "1".repeat(64);
  let reads = 0;
  const id = "test.remote-skills.demo";
  const service = "test.remote-skills.source";
  const checked = (input: unknown) =>
    (input as { contentVersion?: string })?.contentVersion === version;
  const h = await fixture({
    extra: ["agent-tools"],
    sources: [{
      manifest: parsePluginManifest({
        ...bare("test.remote-skills"),
        provides: { [service]: { contract: "yomni.skills.source", apiVersion: 1 } },
      }),
      load: async () => ({
        activate: async () => ({
          services: {
            [service]: {
              contract: "yomni.skills.source", apiVersion: 1,
              methods: {
                catalog: { call: async () => ({ revision: "v1", skills: [{
                  id, invocationId: "mcp:demo", name: "demo", description: "Remote demo",
                  contentVersion: version,
                  remoteSource: { id: "server", name: "Test MCP", uri: "skill://demo/SKILL.md" },
                }] }) },
                validate: { call: async (input) => checked(input) },
                read: { call: async (input) => {
                  if (!checked(input)) throw new Error("Stale content");
                  reads++;
                  return "REMOTE VERIFIED BODY";
                } },
                resources: { call: async () => ({ entries: [{ path: "file.txt", kind: "file" }] }) },
                resource: { call: async () => ({ path: "file.txt", content: "approved file", nextOffset: null }) },
              },
            },
          },
        }),
      }),
    }],
  });
  const tools = new AgentToolsClient({
    catalog: h.handles.toolsCatalog!,
    execution: h.handles.tools!,
    management: h.handles.toolsManagement!,
  });
  const context = { sessionId: "remote-session", runId: "remote-run", signal: new AbortController().signal };
  await tools.setApprovalMode("full");
  const executor = await tools.openExecutor(context);
  try {
    const load = (count: number) => executor.execute({
      id: `load-${count}`, name: "skill_execute", input: { skill: id },
    }, context);
    const read = (count: number) => executor.execute({
      id: `read-${count}`, name: "skill_resource_read", input: { skill: id, path: "file.txt" },
    }, context).catch((error: unknown) => String(error));
    expect(await read(1)).toContain("Load and approve");
    const pending = load(1);
    const snapshot = async () => (await tools.approvals()).pending[0];
    await vi.waitFor(async () => expect(await snapshot()).toMatchObject({
      rememberVersion: true, call: { approvalPreview: { kind: "content-version", source: "Test MCP" } },
    }));
    expect(reads).toBe(0);
    await tools.resolveApproval((await snapshot())!.id, true, true);
    expect(await pending).toContain("REMOTE VERIFIED BODY");
    expect(await read(2)).toContain("approved file");
    version = "2".repeat(64);
    expect(await read(3)).toContain("Load and approve");
    const changed = load(2);
    await vi.waitFor(async () => expect(await snapshot()).toBeDefined());
    await tools.resolveApproval((await snapshot())!.id, false);
    expect(await changed.catch((error: unknown) => String(error))).toContain("PERMISSION_DENIED");
    expect(reads).toBe(1);
  } finally {
    await executor.close();
  }
}, 12_000);

it("loads a document larger than 20 KB such as the featured presentation skill", async () => {
  const h = await fixture();
  const body = "Follow the presentation instructions.\n".repeat(800);
  const path = await skill(join(h.root, "large-document"), "pptx", body);
  await h.client.addRoot(dirname(path));
  const entry = (await h.client.list()).find((item) => item.name === "pptx")!;
  expect(await h.client.read(entry.id)).toContain(body);
});

it("checks network authority before a download and cannot widen a narrowed read budget", async () => {
  const h = await fixture();
  expect((await h.client.market()).entries.length).toBeGreaterThan(0);
  await expect(h.client.market("", 0)).rejects.toThrow(
    /permission|Permission|authorized/,
  );
  await expect(h.client.market("", 0, "skillhub")).rejects.toThrow(
    /permission|Permission|authorized/,
  );
  await expect(h.client.market("pdf")).rejects.toThrow(
    /permission|Permission|authorized/,
  );
  await expect(
    h.client.resolve({ source: "https://example.invalid/skill.zip" }),
  ).rejects.toThrow(/network access/);
  await expect(
    h.host.withCallPolicy!({ permissionBudget: [] }, () =>
      h.client.read("anything"),
    ),
  ).rejects.toThrow(/permission|Permission|authorized/);
});

it("searches through the public catalog with network authority while preserving a narrowed caller budget", async () => {
  const h = await fixture({
    permissions: [
      "yomni.skills.read",
      "yomni.skills.manage",
      "yomni.storage.read",
      "yomni.storage.write",
      "yomni.fs.read",
      "yomni.fs.write",
      "yomni.network.fetch",
    ],
  });
  const search = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      skills: [
        {
          id: "example/skills/pdf",
          source: "example/skills",
          skillId: "pdf",
          name: "pdf",
        },
      ],
      hasMore: true,
    }),
  );
  expect((await h.client.market("pdf")).entries[0]?.source).toBe(
    "example/skills@pdf",
  );
  await expect(
    h.host.withCallPolicy!({ permissionBudget: ["yomni.skills.read"] }, () =>
      h.client.market("pdf"),
    ),
  ).rejects.toThrow(/permission|Permission|authorized/);
  expect(search).toHaveBeenCalledTimes(1);
  expect(
    (
      await h.host.withCallPolicy!({ readOnly: true }, () =>
        h.client.market("pdf"),
      )
    ).entries,
  ).toHaveLength(1);
  const page = await h.host.withCallPolicy!({ readOnly: true }, () =>
    h.client.market("", 0),
  );
  expect(page.source).toBe("skills.sh");
  expect(page.nextPage).toBe(1);
  search.mockResolvedValueOnce(
    Response.json({
      code: 0,
      data: { skills: [{ slug: "pdf", name: "PDF" }], total: 1 },
    }),
  );
  const hub = await h.host.withCallPolicy!({ readOnly: true }, () =>
    h.client.market("pdf", 0, "skillhub"),
  );
  expect(hub.source).toBe("skillhub");
  expect(hub.entries[0]?.source).toBe(
    "https://api.skillhub.cn/api/v1/download?slug=pdf",
  );
  await expect(
    h.host.withCallPolicy!({ permissionBudget: ["yomni.skills.read"] }, () =>
      h.client.market("pdf", 0, "skillhub"),
    ),
  ).rejects.toThrow(/permission|Permission|authorized/);
  await expect(
    h.host.withCallPolicy!({ permissionBudget: ["yomni.skills.read"] }, () =>
      h.client.market("", 1),
    ),
  ).rejects.toThrow(/permission|Permission|authorized/);
});

it("validates local source references through an ordinary provider before advertising and reading them", async () => {
  let valid = true;
  const validator: PluginSource = {
    manifest: parsePluginManifest({
      ...bare("test.validator"),
      permissions: ["yomni.storage.read"],
      provides: {
        "test.validator.skills": {
          contract: "yomni.skills.validation",
          apiVersion: 1,
        },
      },
    }),
    load: async () => ({
      activate: async (host) => ({
        services: {
          "test.validator.skills": createSkillValidator(
            host,
            async (reference) => valid && reference === "current",
          ),
        },
      }),
    }),
  };
  const h = await fixture({ sources: [validator] }),
    path = await skill(join(h.root, "validated"), "pdf");
  await writeFile(
    join(path, "SKILL.md"),
    "---\nname: pdf\ndescription: Validated skill\nsource-validation:\n  provider: test.validator\n  reference: current\n---\nVALIDATED BODY\n",
  );
  await h.client.addRoot(dirname(path));
  const entry = (await h.client.list())[0]!;
  expect(entry).toBeDefined();
  expect(await h.client.read(entry.id)).toContain("VALIDATED BODY");
  valid = false;
  expect(await h.client.list()).toEqual([]);
  await expect(h.client.read(entry.id)).rejects.toThrow(/unavailable/);
});

it("persists concurrent scoped group switches without losing either update and refuses readonly writes", async () => {
  const h = await fixture(),
    root = join(h.root, "scope-root");
  await skill(root, "pdf");
  await skill(root, "docs");
  await h.client.addRoot(root);
  const list = await h.client.list(),
    first = list[0]!,
    second = list[1]!;
  await Promise.all([
    h.client.setEnabled([first.id], false),
    h.client.setEnabled([second.id], false, { projectId: "project" }),
  ]);
  expect(
    (await h.client.withScope({ projectId: "project" }).list()).every(
      (entry) => !entry.enabled,
    ),
  ).toBe(true);
  await expect(
    h.host.withCallPolicy!({ readOnly: true }, () =>
      h.client.setEnabled([first.id], true),
    ),
  ).rejects.toThrow(/authorized/);
  expect(
    (await h.client.list()).find((entry) => entry.id === first.id)?.enabled,
  ).toBe(false);
});

it("loads an unbound conversation's workspace skill through the ordinary tool provider", async () => {
  const h = await fixture({
    extra: [
      "conversations",
      "run-state",
      "conversation-workflow",
      "workspaces",
      "agent-tools",
    ],
  });
  const resources = new WorkspaceResourceClient(
      h.handles.resources!,
      h.handles.leases!,
    ),
    workspace = await resources.allocate();
  await skill(
    join(workspace.path, ".agents/skills"),
    "pdf",
    "SESSION WORKSPACE INSTRUCTIONS",
  );
  const workflow = conversationWorkflowClient({
    query: h.handles.workflowQuery!,
    write: h.handles.workflowWrite!,
  });
  const conversation = await workflow.create(undefined);
  await workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: workspace.id,
    path: workspace.path,
  });
  const tools = new AgentToolsClient({
    execution: h.handles.tools!,
    management: h.handles.toolsManagement!,
  });
  await tools.setApprovalMode("smart");
  const context = {
    sessionId: conversation.id,
    runId: "run",
    signal: new AbortController().signal,
  };
  const executor = await tools.openExecutor(context);
  try {
    expect(
      await executor.execute(
        { id: "skill", name: "skill_execute", input: { skill: "pdf" } },
        context,
      ),
    ).toContain("SESSION WORKSPACE INSTRUCTIONS");
  } finally {
    await executor.close();
  }
  expect(await resources.busy(workspace.id)).toMatchObject({ leases: 0 });
});

it("keeps UTF-8 resource pagination at complete character boundaries", async () => {
  const h = await fixture(),
    directory = await skill(join(h.root, "utf8"), "pdf");
  await writeFile(join(directory, "notes.txt"), `${"x".repeat(15999)}中文`);
  await h.client.addRoot(dirname(directory));
  const entry = (await h.client.list())[0]!,
    first = await h.client.resource(entry.id, "notes.txt");
  expect(first.content).toBe("x".repeat(15999));
  expect(first.nextOffset).toBe(15999);
  const second = await h.client.resource(
    entry.id,
    "notes.txt",
    first.nextOffset!,
  );
  expect(second).toMatchObject({ content: "中文", nextOffset: null });
});

it("withdraws an in-flight source body when that provider is disabled", async () => {
  let enter!: () => void, resume!: () => void;
  const entered = new Promise<void>((done) => {
      enter = done;
    }),
    blocked = new Promise<void>((done) => {
      resume = done;
    });
  const metadata = {
    id: "example.skills.pdf",
    invocationId: "pdf",
    name: "PDF",
    description: "Process PDF documents",
  };
  const source: PluginSource = {
    manifest: parsePluginManifest({
      ...bare("example.skills"),
      permissions: ["yomni.storage.read"],
      skills: [metadata],
      provides: {
        "example.skills.skills": {
          contract: "yomni.skills.source",
          apiVersion: 1,
        },
      },
    }),
    load: async () => ({
      activate: async (host) => ({
        services: {
          "example.skills.skills": createSkillSource(
            host,
            [
              {
                ...metadata,
                read: async () => {
                  enter();
                  await blocked;
                  return "REVOKED BODY";
                },
              },
            ],
            "v1",
          ),
        },
      }),
    }),
  };
  const h = await fixture({ sources: [source] });
  const result = h.client.read(metadata.id),
    rejected = expect(result).rejects.toThrow();
  await entered;
  h.enabled.delete("example.skills");
  const stopped = h.runtime.reconcile(h.enabled);
  resume();
  await stopped;
  await rejected;
  expect(await h.client.list()).toEqual([]);
});
