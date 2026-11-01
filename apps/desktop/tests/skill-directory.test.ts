import { ExecutionResources } from "../src/main/services/execution-resources";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  symlink,
  realpath,
  readFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { ToolExecutor, ToolRegistry } from "@anypal/agent-host";
import { PluginService } from "../src/main/plugins/plugin-service";
import { scanSkillDirectory } from "../src/main/plugins/skill-directory";
import { localSkillSource } from "../src/main/plugins/local-skill-source";
import { installRemoteWorkspaceTransport } from "@anypal/plugin-sdk/workspace-transport";
import { skillEnvelope, skillCatalog } from "./fixtures/skill-envelope";

const cleanups: (() => Promise<void>)[] = [];
it("keeps local skills and prompt preparation usable without probing offline SSH projects", async () => {
  const h = await setup();
  await skill(join(h.global, "local-review"), "local-review", "Local guidance");
  let connected = false;
  const file = vi.fn(async (operation: string, args: unknown[]) => {
    if (!connected) return new Promise(() => {});
    if (operation === "realpath") return args[0];
    if (operation === "readdir") return [];
    throw new Error(`Unexpected operation: ${operation}`);
  });
  const uninstall = installRemoteWorkspaceTransport({
    connected: () => connected,
    file,
    spawn: () => {
      throw new Error("Unexpected remote spawn");
    },
    pty: async () => {
      throw new Error("Unexpected remote terminal");
    },
  });
  cleanups.push(async () => uninstall());
  const remote = "ssh://offline/opt/component";
  h.options.workspaces = new ExecutionResources(() => [
    { id: "one", path: remote },
  ]);
  const sections = await h.service.collectPromptSections({
    ...context,
    workspacePath: remote,
  });
  expect(sections.some((section) => section.id === "ssh-workspace")).toBe(true);
  expect(
    sections.find((section) => section.id === "ssh-workspace")?.text,
  ).toContain(
    "Normal conversation and tools that do not access the server remain available",
  );
  expect(h.catalog().map((item) => item.id)).toContain("local-review");
  expect(file).not.toHaveBeenCalled();
  connected = true;
  await h.service.collectPromptSections({ ...context, workspacePath: remote });
  expect(file.mock.calls.map(([operation]) => operation)).toEqual([
    "realpath",
    "readdir",
    "realpath",
    "readdir",
  ]);
});
it("does not list offline SSH discovery roots as broken extensions and retries after reconnect", async () => {
  const h = await setup();
  let failure: Error | undefined = new Error(
    "connect ECONNREFUSED 127.0.0.1:1070",
  );
  const reads: string[] = [];
  const uninstall = installRemoteWorkspaceTransport({
    async file(operation, args) {
      reads.push(operation);
      if (failure) throw failure;
      if (operation === "realpath") return args[0];
      if (operation === "readdir") return [];
      if (operation === "readFile")
        throw Object.assign(new Error("Missing project configuration"), {
          code: "ENOENT",
        });
      throw new Error(`Unexpected operation: ${operation}`);
    },
    spawn() {
      throw new Error("Unexpected spawn");
    },
    async pty() {
      throw new Error("Unexpected pty");
    },
  });
  cleanups.push(async () => uninstall());
  const remote = "ssh://offline/opt/component";
  h.options.workspaces = new ExecutionResources(() => [
    { id: "one", path: remote },
  ]);
  expect((await h.service.listFresh("one")).errors).toEqual([]);
  expect(reads.filter((operation) => operation !== "readFile")).toEqual([
    "realpath",
    "realpath",
  ]);
  failure = new Error("Permission denied");
  expect((await h.service.listFresh("one")).errors).toHaveLength(2);
  failure = undefined;
  reads.length = 0;
  expect((await h.service.listFresh("one")).errors).toEqual([]);
  expect(reads.filter((operation) => operation !== "readFile")).toEqual([
    "realpath",
    "readdir",
    "realpath",
    "readdir",
  ]);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("identifies skills by directory ID, retaining distinct skills with the same display name", async () => {
  const h = await setup();
  await skill(join(h.global, "team-a", "review"), "Review", "A instructions");
  await skill(join(h.global, "team-b", "review"), "Review", "B instructions");
  await skill(
    join(h.workspace, ".pal", "skills", "team-a", "review"),
    "Project display name",
    "Project A instructions",
  );
  await h.refresh();
  expect(
    h
      .catalog()
      .map((item) => item.id)
      .sort(),
  ).toEqual(["team-a/review", "team-b/review"]);
  const execute = (id: string) =>
    h.executor.execute(
      { id, name: "skill_execute", input: { skill: id } },
      context,
    );
  expect(skillEnvelope(await execute("team-a/review")).instructions).toBe(
    "Project A instructions",
  );
  expect(skillEnvelope(await execute("team-b/review")).instructions).toBe(
    "B instructions",
  );
  expect(JSON.parse(await execute("Review")).error).toContain(
    "Skill unavailable",
  );
});

it("discovers nested skill files and supplies metadata fallbacks from directory IDs", async () => {
  const h = await setup();
  await skill(join(h.global, "bundle"), "Bundle");
  await mkdir(join(h.global, "bundle", "actions"), { recursive: true });
  await writeFile(
    join(h.global, "bundle", "actions", "SKILL.md"),
    "Use the nested action instructions.",
  );
  await skill(join(h.global, "bundle", "examples", "ignored"), "Ignored");
  await h.refresh();
  expect(
    h
      .catalog()
      .map((item) => item.id)
      .sort(),
  ).toEqual(["bundle", "bundle/actions"]);
  const result = await h.executor.execute(
    {
      id: "nested",
      name: "skill_execute",
      input: { skill: "./bundle\\actions" },
    },
    context,
  );
  expect(result).toContain('The "actions" skill is loading');
  expect(result).toContain("Use the nested action instructions.");
});

it("keeps skill module switches application-owned, ignores file enable, and preserves usage settings on restart", async () => {
  const h = await setup();
  const path = join(h.global, "review", "SKILL.md");
  await skill(join(h.global, "review"), "Review");
  await writeFile(
    path,
    "---\nname: Review\ndescription: Review guidance\nenable: false\nallowed-tools: [filesystem_read, terminal_execute]\n---\nFollow the review workflow.",
  );
  await h.refresh();
  const original = await readFile(path, "utf8");
  expect(h.catalog()).toHaveLength(1); // Snow's enable field is not a PAL preference.
  const discovered = (await h.service.listFresh("one")).plugins[0]!;
  await h.service.setEnabled("review", false);
  expect(h.catalog()).toEqual([]);
  expect(await readFile(join(h.root, "config.yml"), "utf8")).toContain(
    discovered.manifest.id + ":",
  );
  expect(await readFile(path, "utf8")).toBe(original);
  await h.service.setEnabled("review", true);
  const result = await h.executor.execute(
    { id: "review", name: "skill_execute", input: { skill: "review" } },
    context,
  );
  expect(result).toMatch(/^<command-message>/);
  expect(result).toContain("<tool-restrictions>");
  expect(result).toContain("- filesystem_read\n- terminal_execute");
  expect(h.executor.definitions({ ...context, projectId: "two" })).toHaveLength(
    1,
  );
  await h.service.setEnabled("review", false);
  expect(h.catalog()).toEqual([]); // Application disablement removes this module everywhere.
  await h.service.setEnabled("review", false);
  await h.service.setEnabled("review", true);
  expect(await readFile(path, "utf8")).toBe(original);
  expect(h.catalog()).toHaveLength(1); // Application enablement applies to both projects.
  expect(h.executor.definitions({ ...context, projectId: "two" })).toHaveLength(
    1,
  );
  await h.service.close();
  const tools = new ToolRegistry();
  const restarted = new PluginService(
    join(h.root, "prefs.json"),
    join(h.root, "storage"),
    tools,
    [],
    h.options,
  );
  cleanups.push(() => restarted.close());
  await restarted.initialize();
  const executor = new ToolExecutor(tools, async () => true);
  expect(executor.definitions(context)).toHaveLength(1);
  expect(executor.definitions({ ...context, projectId: "two" })).toHaveLength(
    1,
  );
  await restarted.setEnabled("review", true);
  expect(executor.definitions(context)).toHaveLength(1);
  expect(await readFile(path, "utf8")).toBe(original);
});

it("refreshes the source again at execution and returns full instructions as unescaped text", async () => {
  const h = await setup();
  const directory = join(h.global, "fresh");
  await skill(directory, "Original", "Old body");
  await h.refresh();
  await skill(
    directory,
    "Changed",
    "First line\nSecond line",
    "Changed description",
  );
  const result = await h.executor.execute(
    { id: "fresh", name: "skill_execute", input: { skill: "fresh" } },
    context,
  );
  expect(result).toMatch(/^<command-message>The "Changed" skill is loading/);
  expect(result).toContain("First line\nSecond line");
  expect(() => JSON.parse(result)).toThrow();
  expect(h.catalog()).toMatchObject([
    { id: "fresh", description: "Changed description" },
  ]);
});
const context = {
  sessionId: "s",
  runId: "r",
  projectId: "one",
  signal: new AbortController().signal,
};
it("refreshes explicitly imported skills without discovery roots, including invalid-file recovery", async () => {
  const h = await setup();
  await h.service.close();
  const directory = join(h.root, "managed", "review");
  await skill(directory, "Original", "Old body");
  const tools = new ToolRegistry();
  const create = () =>
    new PluginService(
      join(h.root, "managed-prefs.json"),
      join(h.root, "managed-storage"),
      tools,
    );
  let service = create();
  cleanups.push(() => service.close());
  await service.initialize();
  await service.importDirectory(
    join(directory, "SKILL.md"),
    "skill",
    undefined,
    undefined,
    "team/review",
  );
  await service.setEnabled("team/review", true);
  const execute = () =>
    tools
      .get("skill_execute")!
      .contribution.execute({ skill: "team/review" }, context);
  await skill(directory, "Updated", "Fresh instructions");
  expect(await execute()).toContain('The "Updated" skill is loading');
  expect(await execute()).toContain("Fresh instructions");
  await writeFile(
    join(directory, "SKILL.md"),
    "---\nname: [broken\n---\nInvalid",
  );
  await expect(execute()).rejects.toThrow("unavailable");
  await skill(directory, "Recovered", "Recovered instructions");
  await service.listFresh("one");
  expect(await execute()).toContain("Recovered instructions");
  await service.close();
  // A further metadata edit while the host is stopped must also refresh on startup.
  await skill(directory, "Restarted", "Restart instructions");
  service = create();
  await service.initialize();
  expect(await execute()).toContain('The "Restarted" skill is loading');
});

it("lets a managed directory ID override a discovered copy without activating its disabled fallback", async () => {
  const h = await setup();
  await skill(join(h.global, "review"), "Shared", "Shared body");
  const directory = join(h.root, "managed", "review");
  await skill(directory, "Managed", "Managed body");
  await h.service.importDirectory(join(directory, "SKILL.md"), "skill");
  await h.service.setEnabled(
    (await h.service.listFresh("one")).plugins[0]!.manifest.id,
    true,
  );
  expect((await h.service.listFresh("one")).plugins).toHaveLength(1);
  expect(
    skillEnvelope(
      await h.executor.execute(
        { id: "managed", name: "skill_execute", input: { skill: "review" } },
        context,
      ),
    ).instructions,
  ).toBe("Managed body");
  await h.service.config.setEnabled("skills", "review", false, null);
  await h.service.prepareConfiguration(context);
  expect(h.executor.definitions(context)).toEqual([]);
});
it("selects an imported workspace skill by its business ownership without making module enablement project-owned", async () => {
  const h = await setup();
  await skill(join(h.global, "review"), "Shared", "Shared body");
  await skill(
    join(h.workspace, ".agents", "skills", "review"),
    "Discovered",
    "Discovered body",
  );
  const directory = join(h.root, "managed", "review");
  await skill(directory, "Managed", "Managed body");
  await h.service.importDirectory(
    join(directory, "SKILL.md"),
    "skill",
    undefined,
    undefined,
    undefined,
    { projectId: "one" },
  );
  const selected = (await h.service.listFresh("one")).plugins[0]!;
  expect(selected.manifest.skills?.[0]?.name).toBe("Managed");
  await h.service.setEnabled(selected.manifest.id, true);
  const execute = async (projectId: string) =>
    skillEnvelope(
      await h.executor.execute(
        { id: projectId, name: "skill_execute", input: { skill: "review" } },
        { ...context, projectId },
      ),
    ).instructions;
  expect(await execute("one")).toBe("Managed body");
  expect(await execute("two")).toBe("Shared body");
  expect(
    h.service
      .list(null)
      .plugins.find((item) => item.manifest.id === selected.manifest.id)?.state,
  ).toBe("active");
});

async function skill(
  directory: string,
  name: string,
  body = "Current instructions",
  description = "Test skill",
) {
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n${body}`,
  );
}
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pal-discovered-skills-"));
  const global = join(root, ".agents", "skills");
  const workspace = join(root, "project");
  const tools = new ToolRegistry();
  const options = {
    skillDirectories: [global],
    workspaces: new ExecutionResources(() => [
      { id: "one", path: workspace },
      { id: "two", path: join(root, "two") },
    ]),
  };
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    tools,
    [],
    options,
  );
  await service.initialize();
  cleanups.push(
    () => rm(root, { recursive: true, force: true }),
    () => service.close(),
  );
  const executor = new ToolExecutor(tools, async () => true);
  const catalog = () =>
    skillCatalog(
      executor.definitions(context).find((t) => t.id === "skill_execute")
        ?.description ?? "",
    ) as { skill: string; id: string; description: string }[];
  const refresh = () => service.collectPromptSections(context);
  return {
    root,
    global,
    workspace,
    tools,
    options,
    service,
    executor,
    catalog,
    refresh,
  };
}

it("refreshes CLI-installed metadata, strips front matter, and removes invalid/deleted skills", async () => {
  const h = await setup();
  const directory = join(h.global, "custom-capability");
  await skill(
    directory,
    "custom-capability",
    "Invoke another available skill when required.",
  );
  await h.refresh();
  expect(h.catalog()).toMatchObject([{ skill: "custom-capability" }]);
  const result = skillEnvelope(
    await h.executor.execute(
      {
        id: "invoke",
        name: "skill_execute",
        input: { skill: "custom-capability" },
      },
      context,
    ),
  );
  expect(result.instructions).toBe(
    "Invoke another available skill when required.",
  );
  expect(result.rootPath).toBe(await realpath(directory));
  await writeFile(
    join(directory, "SKILL.md"),
    "---\ndescription: Test skill\n# Formatting changes do not stale the registry\nname: custom-capability\n---\nReformatted instructions",
  );
  await h.refresh();
  expect(
    skillEnvelope(
      await h.executor.execute(
        {
          id: "formatted",
          name: "skill_execute",
          input: { skill: "custom-capability" },
        },
        context,
      ),
    ).instructions,
  ).toBe("Reformatted instructions");
  await skill(
    directory,
    "renamed-capability",
    "Updated body",
    "Updated description",
  );
  await h.refresh();
  expect(h.catalog()).toMatchObject([
    { skill: "custom-capability", description: "Updated description" },
  ]);
  await writeFile(
    join(directory, "SKILL.md"),
    "---\nname: [invalid\n---\nInvalid metadata",
  );
  await h.refresh();
  expect(h.catalog()).toEqual([]);
  expect(h.service.list("one").errors[0]?.message).toBeTruthy();
  await skill(directory, "restored-capability");
  await h.refresh();
  expect(h.catalog()).toHaveLength(1);
  await rm(directory, { recursive: true });
  await h.refresh();
  expect(h.catalog()).toEqual([]);
});

it("preserves user disablement across scans and restart and scopes project installs", async () => {
  const h = await setup();
  await skill(join(h.workspace, ".agents", "skills", "review"), "review");
  await h.refresh();
  const id = h.catalog()[0]!.id;
  expect(h.executor.definitions({ ...context, projectId: "two" })).toEqual([]);
  await h.service.setEnabled(id, false);
  await h.refresh();
  expect(h.catalog()).toEqual([]);
  await h.service.close();
  const tools = new ToolRegistry();
  const restarted = new PluginService(
    join(h.root, "prefs.json"),
    join(h.root, "storage"),
    tools,
    [],
    h.options,
  );
  cleanups.push(() => restarted.close());
  await restarted.initialize();
  expect(
    new ToolExecutor(tools, async () => true).definitions(context),
  ).toEqual([]);
  await restarted.setEnabled(id, true);
  expect(
    new ToolExecutor(tools, async () => true).definitions(context),
  ).toHaveLength(1);
});

it("uses the project copy of a global skill by name without advertising duplicates", async () => {
  const h = await setup();
  await skill(join(h.global, "review"), "review", "Global instructions");
  await skill(
    join(h.workspace, ".pal", "skills", "review"),
    "review",
    "Project instructions",
  );
  await h.refresh();
  expect(h.catalog()).toHaveLength(1);
  const call = {
    id: "invoke",
    name: "skill_execute",
    input: { skill: "review" },
  };
  expect(
    skillEnvelope(await h.executor.execute(call, context)).instructions,
  ).toBe("Project instructions");
  expect(
    skillEnvelope(
      await h.executor.execute(
        { ...call, id: "other" },
        { ...context, projectId: "two" },
      ),
    ).instructions,
  ).toBe("Global instructions");
  await h.service.config.setEnabled("skills", h.catalog()[0]!.id, false, "one");
  await h.refresh();
  expect(h.catalog()).toEqual([]);
});

it("follows CLI directory links, ignores native staging, and never evaluates scripts", async () => {
  const h = await setup();
  const actual = join(h.root, "actual");
  await skill(actual, "linked");
  await writeFile(
    join(actual, "index.cjs"),
    'throw new Error("Must never execute");',
  );
  await mkdir(h.global, { recursive: true });
  await symlink(
    actual,
    join(h.global, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await skill(join(h.global, "staging", "unapproved"), "unapproved");
  await skill(join(h.global, "installed", "managed"), "managed");
  await h.refresh();
  expect(h.catalog().map((t) => t.skill)).toEqual(["linked"]);
  const scan = await scanSkillDirectory(h.global);
  expect(scan.sources).toHaveLength(1);
});

it("uses the later configured global root for duplicate names and preserves its disabled state", async () => {
  const h = await setup();
  const palSkills = join(h.root, ".pal", "skills");
  h.options.skillDirectories.push(palSkills);
  await skill(join(h.global, "review"), "review", "Shared instructions");
  await skill(join(palSkills, "review"), "review", "PAL instructions");
  await h.refresh();
  expect(h.catalog()).toHaveLength(1);
  const result = skillEnvelope(
    await h.executor.execute(
      { id: "invoke", name: "skill_execute", input: { skill: "review" } },
      context,
    ),
  );
  expect(result.instructions).toBe("PAL instructions");
  await h.service.config.setEnabled("skills", h.catalog()[0]!.id, false, "one");
  await h.refresh();
  expect(h.catalog()).toEqual([]);
});

it("rejects metadata changed after catalog construction", async () => {
  const h = await setup();
  const directory = join(h.root, "race");
  await skill(directory, "old-name");
  const source = await localSkillSource(join(directory, "SKILL.md"));
  const contribution = (await (await source.load()).activate({} as never))!
    .skills![0]!;
  await skill(directory, "new-name");
  await expect(contribution.read(context)).rejects.toThrow("metadata changed");
});

it("refreshes settings from session-owned directories before any model request and isolates their execution", async () => {
  const h = await setup();
  await h.service.close();
  const parent = join(h.root, "conversation-workspaces");
  const owned = join(parent, "owner");
  let workspaces = [
    { projectId: "independent", sessionId: "owner", path: owned },
  ];
  const tools = new ToolRegistry();
  const service = new PluginService(
    join(h.root, "private-prefs.json"),
    join(h.root, "private-storage"),
    tools,
    [],
    {
      skillDirectories: [h.global],
      workspaces: new ExecutionResources(() => [
        { id: "independent", path: parent },
      ]),
      skillWorkspaces: async () => workspaces,
    },
  );
  cleanups.push(() => service.close());
  await service.initialize();
  await skill(join(owned, ".agents", "skills", "interview"), "interview");
  const snapshot = await service.listFresh("independent", "owner");
  expect(snapshot.plugins).toHaveLength(1);
  expect(service.list(null).plugins.map((item) => item.manifest.id)).toContain(
    snapshot.plugins[0]!.manifest.id,
  );
  expect(service.list("").plugins).toEqual([]);
  expect(snapshot.plugins[0]).toMatchObject({
    effectiveEnabled: true,
  });
  const executor = new ToolExecutor(tools, async () => true);
  const ownContext = {
    ...context,
    projectId: "independent",
    sessionId: "owner",
    workspacePath: owned,
  };
  const siblingContext = {
    ...ownContext,
    sessionId: "sibling",
    workspacePath: join(parent, "sibling"),
  };
  expect(executor.definitions(ownContext)).toHaveLength(1);
  expect(executor.definitions(siblingContext)).toEqual([]);
  const execute = tools.get("skill_execute")!.contribution.execute;
  expect(await execute({ skill: "interview" }, ownContext)).toContain(
    'The "interview" skill is loading',
  );
  await expect(execute({ skill: "interview" }, siblingContext)).rejects.toThrow(
    "unavailable",
  );
  await service.collectPromptSections(ownContext);
  workspaces = [];
  expect((await service.listFresh("independent")).plugins).toEqual([]);
});

it("lists only the user copy of a bundled skill and keeps the disabled copy visible", async () => {
  const h = await setup();
  await h.service.close();
  const bundled = join(h.root, "bundled", "catalog-helper");
  await skill(bundled, "catalog-helper");
  const defaults = join(h.root, "defaults.yml");
  await writeFile(
    defaults,
    "version: 1\nprofiles:\n  default:\n    plugins:\n      pal.catalog-helper: { enabled: true }\n",
  );
  await skill(join(h.global, "catalog-helper"), "catalog-helper");
  const tools = new ToolRegistry();
  const service = new PluginService(
    join(h.root, "dedup-prefs.json"),
    join(h.root, "dedup-storage"),
    tools,
    [],
    {
      ...h.options,
      defaultComposition: defaults,
      bundledSkills: [
        await localSkillSource(join(bundled, "SKILL.md"), "pal.catalog-helper"),
      ],
    },
  );
  cleanups.push(() => service.close());
  await service.initialize();
  const snapshot = await service.listFresh("one");
  expect(snapshot.plugins).toHaveLength(1);
  expect(snapshot.plugins[0]!.origin).toBe("installed");
  await service.setEnabled(snapshot.plugins[0]!.manifest.id, false);
  const disabled = await service.listFresh("one");
  expect(disabled.plugins).toHaveLength(1);
  expect(disabled.plugins[0]!.effectiveEnabled).toBe(false);
  expect(
    new ToolExecutor(tools, async () => true).definitions(context),
  ).toEqual([]);
});

it("keeps a workspace override local without hiding the global copy from sibling conversations", async () => {
  const h = await setup();
  await skill(join(h.global, "review"), "review", "Global body");
  const local = join(h.root, "owned-workspace");
  await skill(
    join(local, ".agents", "skills", "review"),
    "review",
    "Session body",
  );
  const ownContext = { ...context, workspacePath: local };
  await h.service.collectPromptSections(ownContext);
  const call = {
    id: "private",
    name: "skill_execute",
    input: { skill: "review" },
  };
  expect(
    skillEnvelope(await h.executor.execute(call, ownContext)).instructions,
  ).toBe("Session body");
  expect(
    skillEnvelope(
      await h.executor.execute(
        { ...call, id: "global" },
        { ...context, sessionId: "other" },
      ),
    ).instructions,
  ).toBe("Global body");
});
