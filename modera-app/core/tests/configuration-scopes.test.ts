import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { ToolRegistry, ToolExecutor } from "@modera/agent-host";
import type { PluginSource } from "@modera/plugin-host";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { PluginConfigStore } from "../apps/desktop/src/main/plugins/plugin-config-store";
import { setLayerEnabled } from "../apps/desktop/src/main/plugins/composition-store";
import { ToolSettingsService } from "../apps/desktop/src/main/tools/tool-settings-service";
import { SkillInstaller } from "../apps/desktop/src/main/extensions/skill-installer";
import { AttachmentService } from "../apps/desktop/src/main/extensions/attachment-service";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import type { Conversation, SessionId } from "@modera/contracts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture(
  hold?: { entered(): void; wait: Promise<void> },
  projectDirectory?: string,
) {
  const root = await mkdtemp(join(tmpdir(), "modera-scopes-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const project = projectDirectory ?? join(root, "project");
  const workspaces = ["a", "b"].map((sessionId) => ({
    projectId: "independent",
    sessionId,
    path: join(root, sessionId),
  }));
  const registry = new ToolRegistry();
  const definition = {
    id: "configuration_echo",
    title: "Echo configuration",
    description: "Test",
    inputSchema: { type: "object" },
    requiredPermissions: [],
  };
  const source: PluginSource = {
    manifest: {
      declarations: {
        provides: {
          ui: [{ id: "test.settings.header", slot: "conversation.header" }],
          commands: [{ id: "test.settings.echo", title: "Echo settings" }],
        },
      },
      apiVersion: 1,
      id: "test.settings",
      name: "Settings",
      version: "1",
      main: "index.cjs",
      permissions: [],
      tools: [definition],
      extensions: ["conversation.header"],
      contributions: ["commands"],
      config: { count: { type: "number", title: "Count", default: 1 } },
    },
    load: async () => ({
      activate: async (host) => ({
        ui: [
          {
            id: "test.settings.header",
            slot: "conversation.header",
            requiredPermissions: [],
            render: async (_request, context) => ({
              title: String(
                (await host.config!.read(context.projectId)).values.count,
              ),
              children: [],
            }),
          },
        ],
        commands: [
          {
            id: "test.settings.echo",
            title: "Echo settings",
            execute: () => {},
          },
        ],
        tools: [
          {
            definition,
            execute: async (input, context) => {
              if (hold && (input as { hold?: boolean }).hold) {
                hold.entered();
                await Promise.race([
                  hold.wait,
                  new Promise<void>((_, reject) => {
                    context.signal.addEventListener(
                      "abort",
                      () => reject(context.signal.reason),
                      { once: true },
                    );
                  }),
                ]);
              }
              return (await host.config!.read(context.projectId)).values;
            },
          },
        ],
      }),
    }),
  };
  const service = new PluginService(
    join(root, "plugins.json"),
    join(root, "storage"),
    registry,
    [source],
    {
      projects: () => [
        { id: "p", path: project },
        { id: "independent", path: join(root, "virtual") },
      ],
      skillDirectories: [],
      skillWorkspaces: async () => workspaces,
    },
  );
  cleanups.push(() => service.close());
  await service.initialize();
  const context = (sessionId: string, projectId = "independent") => ({
    sessionId,
    projectId,
    runId: "test",
    signal: new AbortController().signal,
  });
  const executor = new ToolExecutor(registry, async () => true);
  return {
    root,
    project,
    workspaces,
    registry,
    source,
    service,
    executor,
    context,
  };
}
it("isolates independent workspace switches and config during concurrent plugin calls", async () => {
  const h = await fixture();
  await h.service.setEnabled("test.settings", null, true);
  const global = await h.service.config.fresh("test.settings", null);
  await h.service.updateConfig({
    id: "test.settings",
    projectId: null,
    revision: global.revision,
    overrides: { count: 2 },
  });
  const a = await h.service.config.fresh("test.settings", "independent", "a");
  await h.service.updateConfig({
    id: "test.settings",
    projectId: "independent",
    sessionId: "a",
    revision: a.revision,
    overrides: { count: 4 },
  });
  const calls = await Promise.all(
    ["a", "b"].map((id) =>
      h.executor.execute(
        { id, name: "configuration_echo", input: {} },
        h.context(id),
      ),
    ),
  );
  expect(calls.map((value) => JSON.parse(value))).toEqual([
    { count: 4 },
    { count: 2 },
  ]);
  await h.service.setEnabled(
    "test.settings",
    "independent",
    false,
    undefined,
    undefined,
    "a",
  );
  expect(h.executor.definitions(h.context("a"))).toEqual([]);
  expect(h.executor.definitions(h.context("b"))).toHaveLength(1);
  expect(h.service.uiList("independent", "a")).toEqual([]);
  expect(h.service.uiList("independent", "b")).toHaveLength(1);
  expect(h.service.commandList("independent", "a")).toEqual([]);
  expect(h.service.commandList("independent", "b")).toHaveLength(1);
  await expect(
    h.service.commandExecute("test.settings.echo", "independent", "a"),
  ).rejects.toThrow("unavailable");
  await expect(
    h.service.uiRequest(
      { id: "test.settings.header", sessionId: "a", locale: "en" },
      h.context("a"),
    ),
  ).rejects.toThrow("unavailable");
  expect(
    await h.service.uiRequest(
      { id: "test.settings.header", sessionId: "b", locale: "en" },
      h.context("b"),
    ),
  ).toMatchObject({ title: "2" });
  expect(
    (await h.service.listFresh("independent", "a")).plugins[0]!
      .effectiveEnabled,
  ).toBe(false);
  expect(
    (await h.service.listFresh("independent", "b")).plugins[0]!
      .effectiveEnabled,
  ).toBe(true);
  await h.service.setEnabled(
    "test.settings",
    "independent",
    null,
    undefined,
    undefined,
    "a",
  );
  expect(h.executor.definitions(h.context("a"))).toHaveLength(1);
  expect(
    (await h.service.config.fresh("test.settings", "independent", "a")).values
      .count,
  ).toBe(4); // Reset switch retains parameters.
  expect(
    await readFile(await h.service.config.target("independent", "a"), "utf8"),
  ).toContain("count: 4");
});
it("ignores workspace configuration and stores project settings in user data", async () => {
  const h = await fixture();
  await mkdir(join(h.project, ".modera"), { recursive: true });
  const legacy = join(h.project, ".modera", "config.yml");
  await writeFile(legacy, "version: [broken");
  const before = await readFile(legacy, "utf8");
  await h.service.config.fresh("test.settings", "p");
  await h.service.setEnabled("test.settings", "p", true);
  expect(await readFile(legacy, "utf8")).toBe(before);
  expect(await h.service.config.target("p")).toBe(
    join(h.root, "configuration", "projects", "scope-p", "config.yml"),
  );
  expect(h.service.list("p").configurationDiagnostics).toEqual([]);
});
it("uses hand-edited project YAML in user data in both the editor and plugin runtime", async () => {
  const h = await fixture();
  await h.service.setEnabled("test.settings", null, true);
  await mkdir(join(h.root, "configuration", "projects", "scope-p"), {
    recursive: true,
  });
  await writeFile(
    await h.service.config.target("p"),
    "version: 1\nprofiles:\n  default:\n    plugins:\n      test.settings:\n        config: { count: 8 }\n",
  );
  await h.service.collectPromptSections(h.context("p-chat", "p"));
  const editor = await h.service.config.fresh("test.settings", "p");
  const result = await h.executor.execute(
    { id: "yaml", name: "configuration_echo", input: {} },
    h.context("p-chat", "p"),
  );
  expect(JSON.parse(result)).toEqual(editor.values);
  expect(editor.values.count).toBe(8);
});
it("does not broadcast a new UI refresh in response to every unchanged list read", async () => {
  const h = await fixture();
  let notices = 0;
  const stop = h.service.onUiChanged(() => {
    notices++;
  });
  await h.service.listFresh("independent", "a");
  await h.service.listFresh("independent", "a");
  stop();
  expect(notices).toBe(0);
});
it("keeps new independent settings readable before a conversation is saved and persists it on write", async () => {
  const h = await fixture();
  const saved = new Map<SessionId, Conversation>();
  const conversations = new ConversationService({
    list: async () => [...saved.values()],
    get: async (id) => saved.get(id) ?? null,
    save: async (value) => {
      saved.set(value.id, value);
    },
  });
  const draft = await conversations.create("independent");
  const registry = new ToolRegistry();
  const service = new PluginService(
    join(h.root, "draft-plugins.json"),
    join(h.root, "draft-storage"),
    registry,
    [h.source],
    {
      projects: () => [],
      skillDirectories: [],
      skillWorkspaces: async () =>
        (await conversations.list("independent")).map((value) => ({
          projectId: "independent",
          sessionId: value.id,
          path: join(h.root, "drafts", value.id),
        })),
      configurationWorkspace: async (_project, id) =>
        id && (await conversations.get(id as SessionId))
          ? join(h.root, "drafts", id)
          : undefined,
      configurationScopeCommitted: async (project, id) => {
        if (project === "independent" && id)
          await conversations.update(id as SessionId, {});
      },
    },
  );
  cleanups.push(() => service.close());
  await service.initialize();
  await service.setEnabled("test.settings", null, true);
  const snapshot = await service.config.fresh(
    "test.settings",
    "independent",
    draft.id,
  );
  expect(saved.size).toBe(0);
  await service.updateConfig({
    id: "test.settings",
    projectId: "independent",
    sessionId: draft.id,
    revision: snapshot.revision,
    overrides: { count: 9 },
  });
  expect(saved.has(draft.id)).toBe(true);
  const executor = new ToolExecutor(registry, async () => true);
  expect(
    JSON.parse(
      await executor.execute(
        { id: "draft", name: "configuration_echo", input: {} },
        h.context(draft.id),
      ),
    ),
  ).toEqual({ count: 9 });
  expect(
    await readFile(
      await h.service.config.target("independent", draft.id),
      "utf8",
    ),
  ).toContain("count: 9");
});
it("clears legacy skill-owner enablement when canonical skill overrides inherit", async () => {
  const h = await fixture();
  const path = await h.service.config.target("p");
  await setLayerEnabled(path, "default", "skill.old-hash", false);
  await h.service.config.setEnabled(
    "skills",
    "review",
    null,
    "p",
    undefined,
    "skill.old-hash",
  );
  expect(await readFile(path, "utf8")).not.toContain("enabled:");
});
it("warns about project endpoint definitions while retaining scoped MCP enablement", async () => {
  const h = await fixture();
  await mkdir(join(h.root, "configuration", "projects", "scope-p"), {
    recursive: true,
  });
  await writeFile(
    await h.service.config.target("p"),
    "version: 1\nprofiles:\n  default:\n    mcp:\n      example: { url: 'https://example.com/mcp', enabled: false }\n",
  );
  const list = await h.service.listFresh("p");
  expect(
    list.configurationDiagnostics?.some((value) =>
      value.message.includes("MCP endpoint example"),
    ),
  ).toBe(true);
});
it("detects inherited external edits and retains enablement when parameters reset", async () => {
  const h = await fixture();
  await h.service.setEnabled("test.settings", null, true);
  const snapshot = await h.service.config.fresh("test.settings", "p");
  const global = await h.service.config.fresh("test.settings", null);
  await h.service.updateConfig({
    id: "test.settings",
    projectId: null,
    revision: global.revision,
    overrides: { count: 3 },
  });
  await expect(
    h.service.updateConfig({
      id: "test.settings",
      projectId: "p",
      revision: snapshot.revision,
      overrides: { count: 4 },
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await h.service.setEnabled("test.settings", "p", false);
  const scoped = await h.service.config.fresh("test.settings", "p");
  await h.service.updateConfig({
    id: "test.settings",
    projectId: "p",
    revision: scoped.revision,
    overrides: {},
  });
  expect(h.service.list("p").plugins[0]!.projectOverride).toBe(false);
});
it("migrates legacy parameters once without overwriting YAML or changing the backup", async () => {
  const h = await fixture();
  const file = join(h.root, "migrate.yml"),
    legacyFile = join(h.root, "old.json");
  const original = JSON.stringify({
    "test.settings": {
      revision: 5,
      global: { count: 2 },
      projects: { p: { count: 3 }, independent: { count: 99 } },
    },
  });
  await writeFile(legacyFile, original);
  const store = new PluginConfigStore(file, () => h.source.manifest, {
    legacyFile,
    projects: () => [{ id: "p", path: h.project }],
  });
  await store.initialize();
  expect((await store.fresh("test.settings", "p")).values.count).toBe(3);
  expect(store.read("test.settings", null).values.count).toBe(2);
  expect(await readFile(legacyFile, "utf8")).toBe(original);
  const snapshot = await store.fresh("test.settings", null);
  await store.update({
    id: "test.settings",
    projectId: null,
    revision: snapshot.revision,
    overrides: { count: 7 },
  });
  await store.initialize();
  expect(store.read("test.settings", null).values.count).toBe(7);
});
it("shares tool preferences with the same layers and supports conversation inheritance", async () => {
  const h = await fixture();
  await h.service.setEnabled("test.settings", null, true);
  const settings = new ToolSettingsService(
    join(h.root, "tools.json"),
    h.registry,
  );
  settings.useConfiguration(h.service.config);
  await settings.initialize();
  await settings.setEnabled(["configuration_echo"], false, false);
  expect(h.executor.definitions(h.context("a"))).toEqual([]);
  await settings.setEnabled(["configuration_echo"], true, false, {
    projectId: "independent",
    sessionId: "a",
  });
  expect(h.executor.definitions(h.context("a"))).toHaveLength(1);
  expect(h.executor.definitions(h.context("b"))).toEqual([]);
  expect(
    (await settings.settings({ projectId: "independent", sessionId: "a" }))
      .tools[0],
  ).toMatchObject({ enabled: true, source: "project", override: true });
  await settings.setEnabled(["configuration_echo"], null, false, {
    projectId: "independent",
    sessionId: "a",
  });
  expect(h.executor.definitions(h.context("a"))).toEqual([]);
  await settings.setEnabled(["configuration_echo"], true, false);
  expect(h.executor.definitions(h.context("a"))).toHaveLength(1);
  expect(
    await readFile(await h.service.config.target("independent", "a"), "utf8"),
  ).not.toContain("enabled: true");
});
it("installs skills in the selected directory and keeps managed project files out of other scopes", async () => {
  const h = await fixture();
  const root = join(h.root, "skills"),
    source = join(h.root, "source", "review");
  await mkdir(source, { recursive: true });
  const contents =
    "---\nname: review\ndescription: Review instructions\n---\nFollow the requested review.";
  await writeFile(join(source, "SKILL.md"), contents);
  const installer = new SkillInstaller(
    root,
    h.service,
    new AttachmentService(join(h.root, "attachments")),
  );
  const resolve = async () =>
    (await installer.resolve({ source }, h.context("a").signal)).plans![0]!;
  const local = await installer.install(
    (await resolve()).id,
    "p",
    h.context("a").signal,
  );
  expect(local.rootPath).toBe(join(h.project, ".modera", "skills", "review"));
  expect(
    h.service
      .list("independent", "a")
      .plugins.filter((item) => item.manifest.kind === "skill"),
  ).toEqual([]);
  const global = await installer.install(
    (await resolve()).id,
    null,
    h.context("a").signal,
  );
  expect(global.rootPath).toBe(join(root, "review"));
  expect(
    h.service
      .list("independent", "b")
      .plugins.filter((item) => item.manifest.kind === "skill"),
  ).toHaveLength(1);
  expect(
    h.service
      .list("p")
      .plugins.filter((item) => item.manifest.kind === "skill"),
  ).toHaveLength(1);
  await h.service.uninstall(local.skillId);
  await h.service.listFresh("p");
  expect(
    h.service
      .list("p")
      .plugins.some((item) => item.manifest.id === local.skillId),
  ).toBe(false); // Native marker prevents re-discovery after uninstall.
  const privateSource = join(h.root, "source", "private-review");
  await mkdir(privateSource);
  await writeFile(
    join(privateSource, "SKILL.md"),
    contents.replace("name: review", "name: private-review"),
  );
  const plan = (
    await installer.resolve({ source: privateSource }, h.context("a").signal)
  ).plans![0]!;
  const own = await installer.install(
    plan.id,
    "independent",
    h.context("a").signal,
    "enable",
    "a",
  );
  expect(own.rootPath).toBe(
    join(h.workspaces[0]!.path, ".modera", "skills", "private-review"),
  );
  expect(
    h.service
      .list("independent", "a")
      .plugins.some((item) => item.manifest.id === own.skillId),
  ).toBe(true);
  expect(
    h.service
      .list("independent", "b")
      .plugins.some((item) => item.manifest.id === own.skillId),
  ).toBe(false);
  expect(await readFile(join(own.rootPath, "SKILL.md"), "utf8")).toBe(
    contents.replace("name: review", "name: private-review"),
  );
});
it("does not overwrite a conflicting skill directory or delete it on installation failure", async () => {
  const h = await fixture();
  const source = join(h.root, "source", "review"),
    target = join(h.project, ".modera", "skills", "review");
  await mkdir(source, { recursive: true });
  await mkdir(target, { recursive: true });
  await writeFile(
    join(source, "SKILL.md"),
    "---\nname: review\ndescription: Review\n---\nNew instructions.",
  );
  await writeFile(join(target, "SKILL.md"), "Existing user file.");
  const installer = new SkillInstaller(
    join(h.root, "skills"),
    h.service,
    new AttachmentService(join(h.root, "attachments")),
  );
  const plan = (await installer.resolve({ source }, h.context("a").signal))
    .plans![0]!;
  await expect(
    installer.install(plan.id, "p", h.context("a").signal),
  ).rejects.toThrow("not overwritten");
  expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe(
    "Existing user file.",
  );
});
it("imports a project skill disabled even when the same global skill is enabled", async () => {
  const h = await fixture();
  const source = join(h.root, "review");
  await mkdir(source);
  await writeFile(
    join(source, "SKILL.md"),
    "---\nname: review\ndescription: Review fixture\n---\nReview the task.",
  );
  const installer = new SkillInstaller(
    join(h.root, "skills"),
    h.service,
    new AttachmentService(join(h.root, "attachments")),
  );
  const plan = async () =>
    (await installer.resolve({ source }, h.context("a").signal)).plans![0]!;
  await installer.install((await plan()).id, null, h.context("a").signal);
  const local = await installer.install(
    (await plan()).id,
    "p",
    h.context("a").signal,
    "disabled",
  );
  expect(
    h.service
      .list("p")
      .plugins.find((item) => item.manifest.id === local.skillId)
      ?.effectiveEnabled,
  ).toBe(false);
  expect(await readFile(await h.service.config.target("p"), "utf8")).toContain(
    "enabled: false",
  );
});
it("commits beside the project destination even when application staging is on another volume", async () => {
  const artifacts = join(process.cwd(), "artifacts");
  await mkdir(artifacts, { recursive: true });
  const project = await mkdtemp(join(artifacts, "modera-skill-volume-"));
  cleanups.push(() => rm(project, { recursive: true, force: true }));
  const h = await fixture(undefined, project);
  const source = join(h.root, "cross-volume");
  await mkdir(source);
  await writeFile(
    join(source, "SKILL.md"),
    "---\nname: cross-volume\ndescription: Installation fixture\n---\nReview the requested task.",
  );
  const installer = new SkillInstaller(
    join(h.root, "skills"),
    h.service,
    new AttachmentService(join(h.root, "attachments")),
  );
  const plan = (await installer.resolve({ source }, h.context("a").signal))
    .plans![0]!;
  const result = await installer.install(plan.id, "p", h.context("a").signal);
  expect(result.rootPath).toBe(
    join(project, ".modera", "skills", "cross-volume"),
  );
  expect(await readdir(join(project, ".modera", "skills"))).toEqual([
    "cross-volume",
  ]);
  expect(
    await readFile(join(result.rootPath, ".modera-install.json"), "utf8"),
  ).toContain(plan.hash);
});
it("can enable a globally disabled plugin in one conversation and does not abort another enabled conversation", async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await fixture({ entered, wait });
  await h.service.setEnabled("test.settings", null, true);
  await h.service.setEnabled("test.settings", null, false);
  await h.service.setEnabled(
    "test.settings",
    "independent",
    true,
    undefined,
    undefined,
    "a",
  );
  expect(h.executor.definitions(h.context("a"))).toHaveLength(1);
  expect(h.executor.definitions(h.context("b"))).toEqual([]);
  await h.service.setEnabled(
    "test.settings",
    "independent",
    true,
    undefined,
    undefined,
    "b",
  );
  const active = h.executor.execute(
    { id: "running-b", name: "configuration_echo", input: { hold: true } },
    h.context("b"),
  );
  await started;
  await h.service.setEnabled(
    "test.settings",
    "independent",
    false,
    undefined,
    undefined,
    "a",
  );
  release();
  expect(JSON.parse(await active)).toEqual({ count: 1 });
});
