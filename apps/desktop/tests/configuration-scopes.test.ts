import { ExecutionResources } from "../src/main/services/execution-resources";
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
import { ToolRegistry, ToolExecutor } from "@anypal/agent-host";
import type { PluginSource } from "@anypal/plugin-host";
import { PluginService } from "../src/main/plugins/plugin-service";
import { PluginConfigStore } from "../src/main/plugins/plugin-config-store";
import { setLayerEnabled } from "../src/main/plugins/composition-store";
import { ToolSettingsService } from "../src/main/tools/tool-settings-service";
import { SkillInstaller } from "../src/main/extensions/skill-installer";
import { AttachmentService } from "../src/main/extensions/attachment-service";
import { ConversationService } from "../src/main/services/conversation-service";
import type { Conversation, SessionId } from "@anypal/contracts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture(
  hold?: { entered(): void; wait: Promise<void> },
  projectDirectory?: string,
) {
  const root = await mkdtemp(join(tmpdir(), "pal-scopes-"));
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
          ui: [{ id: "test.settings.header", slot: "pal.conversation.header" }],
          commands: [
            {
              id: "test.settings.echo",
              title: "Echo settings",
              requiredPermissions: [],
              inputSchema: { type: "object" },
              accountMenu: { title: "Settings" },
            },
          ],
        },
      },
      apiVersion: 1,
      id: "test.settings",
      name: "Settings",
      version: "1",
      main: "index.cjs",
      permissions: [],
      tools: [definition],
      extensions: ["pal.conversation.header"],
      hostRenderers: { header: { root: "ui", entry: "header.js" } },
      contributions: ["commands"],
      config: { count: { type: "number", title: "Count", default: 1 } },
    },
    load: async () => ({
      activate: async (host) => ({
        ui: [
          {
            id: "test.settings.header",
            slot: "pal.conversation.header",
            hostRenderer: "header",
            requiredPermissions: [],
            render: async (_request, context) => ({
              title: String((await host.config!.read()).values.count),
              children: [],
            }),
          },
        ],
        commands: [
          {
            id: "test.settings.echo",
            title: "Echo settings",
            run: () => {},
            requiredPermissions: [],
            inputSchema: { type: "object" },
            accountMenu: { title: "Settings" },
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
              return (await host.config!.read()).values;
            },
          },
        ],
      }),
    }),
    readFrontend: async () => ({
      mime: "text/javascript",
      body: new TextEncoder().encode(
        "export default function Header() { return null; }",
      ),
    }),
  };
  const service = new PluginService(
    join(root, "plugins.json"),
    join(root, "storage"),
    registry,
    [source],
    {
      workspaces: new ExecutionResources(() => [
        { id: "p", path: project },
        { id: "independent", path: join(root, "virtual") },
      ]),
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
  await h.service.setEnabled("test.settings", true);
  const config = await h.service.config.fresh("test.settings");
  await h.service.updateConfig({
    id: "test.settings",
    revision: config.revision,
    overrides: { count: 4 },
  });
  const contexts = ["a", "b"].map((id) => h.context(id));
  const results = await Promise.all(
    contexts.map((context, i) =>
      h.executor.execute(
        { id: String(i), name: "configuration_echo", input: {} },
        context,
      ),
    ),
  );
  expect(results.map((value) => JSON.parse(value))).toEqual([
    { count: 4 },
    { count: 4 },
  ]);
  const views = await Promise.all(
    contexts.map((context) =>
      h.service.uiRequest(
        {
          id: "test.settings.header",
          sessionId: context.sessionId,
          locale: "en",
        },
        context,
      ),
    ),
  );
  expect(views.map((view) => view.title)).toEqual(["4", "4"]);
  await h.service.setEnabled("test.settings", false);
  for (const context of contexts) {
    expect(h.executor.definitions(context)).toEqual([]);
    expect(h.service.uiList("independent", context.sessionId)).toEqual([]);
  }
  await h.service.setEnabled("test.settings", true);
  expect((await h.service.config.fresh("test.settings")).values.count).toBe(4);
});
it("ignores workspace configuration and stores project settings in user data", async () => {
  const h = await fixture();
  await mkdir(join(h.project, ".pal"), { recursive: true });
  const legacy = join(h.project, ".pal", "config.yml");
  await writeFile(legacy, "version: [broken");
  const before = await readFile(legacy, "utf8");
  await h.service.config.fresh("test.settings");
  await h.service.setEnabled("test.settings", true);
  expect(await readFile(legacy, "utf8")).toBe(before);
  expect(await h.service.config.target("p")).toBe(
    join(h.root, "configuration", "projects", "scope-p", "config.yml"),
  );
  expect(h.service.list("p").configurationDiagnostics).toEqual([]);
});
it("uses hand-edited project YAML in user data in both the editor and plugin runtime", async () => {
  const h = await fixture();
  await h.service.setEnabled("test.settings", true);
  await mkdir(join(h.root, "configuration", "projects", "scope-p"), {
    recursive: true,
  });
  await writeFile(
    await h.service.config.target("p"),
    "version: 1\nprofiles:\n  default:\n    plugins:\n      test.settings:\n        config: { count: 8 }\n",
  );
  await h.service.collectPromptSections(h.context("p-chat", "p"));
  const editor = await h.service.config.fresh("test.settings");
  const result = await h.executor.execute(
    { id: "yaml", name: "configuration_echo", input: {} },
    h.context("p-chat", "p"),
  );
  expect(JSON.parse(result)).toEqual(editor.values);
  expect(editor.values.count).toBe(1);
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
  await h.service.setEnabled("test.settings", true);
  const config = await h.service.config.fresh("test.settings");
  await h.service.updateConfig({
    id: "test.settings",
    revision: config.revision,
    overrides: { count: 9 },
  });
  expect((await h.service.config.fresh("test.settings")).values.count).toBe(9);
  expect((await h.service.listFresh("")).plugins[0]?.effectiveEnabled).toBe(
    true,
  );
  expect(await readdir(h.root)).not.toContain("configuration");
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
  await h.service.prepareConfiguration(h.context("mcp", "p"));
  const list = await h.service.listFresh("p");
  expect(
    list.configurationDiagnostics?.some((value) =>
      value.message.includes("MCP endpoint example"),
    ),
  ).toBe(true);
});
it("detects inherited external edits and retains enablement when parameters reset", async () => {
  const h = await fixture();
  await h.service.setEnabled("test.settings", true);
  const snapshot = await h.service.config.fresh("test.settings");
  const global = await h.service.config.fresh("test.settings");
  await h.service.updateConfig({
    id: "test.settings",

    revision: global.revision,
    overrides: { count: 3 },
  });
  await expect(
    h.service.updateConfig({
      id: "test.settings",

      revision: snapshot.revision,
      overrides: { count: 4 },
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await h.service.setEnabled("test.settings", false);
  const scoped = await h.service.config.fresh("test.settings");
  await h.service.updateConfig({
    id: "test.settings",

    revision: scoped.revision,
    overrides: {},
  });
  expect(h.service.list("p").plugins[0]!.enabled).toBe(false);
});
it("shares tool preferences with the same layers and supports conversation inheritance", async () => {
  const h = await fixture();
  await h.service.setEnabled("test.settings", true);
  const settings = new ToolSettingsService(h.registry, h.service.config);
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
  expect(local.rootPath).toBe(join(h.project, ".pal", "skills", "review"));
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
    join(h.workspaces[0]!.path, ".pal", "skills", "private-review"),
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
    target = join(h.project, ".pal", "skills", "review");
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
  expect(await readFile(h.service.config.file, "utf8")).toContain(
    "enabled: false",
  );
});
it("commits beside the project destination even when application staging is on another volume", async () => {
  const artifacts = join(process.cwd(), "artifacts");
  await mkdir(artifacts, { recursive: true });
  const project = await mkdtemp(join(artifacts, "pal-skill-volume-"));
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
  expect(result.rootPath).toBe(join(project, ".pal", "skills", "cross-volume"));
  expect(await readdir(join(project, ".pal", "skills"))).toEqual([
    "cross-volume",
  ]);
  expect(
    await readFile(join(result.rootPath, ".pal-install.json"), "utf8"),
  ).toContain(plan.hash);
});
it("can enable a globally disabled plugin in one conversation and does not abort another enabled conversation", async () => {
  let entered = 0;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await fixture({
    entered() {
      entered++;
    },
    wait,
  });
  await h.service.setEnabled("test.settings", true);
  const contexts = ["a", "b"].map((id) => h.context(id));
  const running = contexts.map((context, i) =>
    h.executor.execute(
      { id: String(i), name: "configuration_echo", input: { hold: true } },
      context,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(entered).toBe(2);
  await h.service.setEnabled("test.settings", false);
  const results = await Promise.all(running);
  expect(results.every((result) => result.includes("PLUGIN_DEACTIVATED"))).toBe(
    true,
  );
  release();
});
