import { mkdtemp, writeFile, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { SkillsClient } from "@yomni/plugin-sdk/skills";
import type { PluginSource } from "@yomni/plugin-host";
import { PluginService } from "../src/main/plugins/plugin-service";
import { desktopDataSource } from "../src/main/plugins/embedded/desktop-data";
import { nativeBrowserSource } from "../src/main/platform/native-browser-source";
import {
  DirectoryGrantRegistry,
  directoryGrantsSource,
} from "../src/main/platform/directory-grants-source";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { extensionOwnerFixture } from "./fixtures/extension-owner";
import {
  conversationOwnerSources,
  conversationClientSource,
} from "./fixtures/conversation-bridge";
import type { ConversationService } from "../src/main/services/conversation-service";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-skills-public-")),
    h = await extensionOwnerFixture(root);
  cleanups.push(async () => {
    await h.close();
    await rm(root, { recursive: true, force: true });
  });
  return { ...h, root };
}

it("activates the shipped visualization source and revokes its public tools, skill and UI together", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-shipped-visualize-"));
  let conversations!: ConversationService,
    skills!: SkillsClient,
    tools!: AgentToolsClient;
  const directory =
    process.env.YOMNI_VISUALIZE_TEST_DIRECTORY ??
    process.env.YOMNI_VISUALIZE_TEST_DIRECTORY ??
    join(import.meta.dirname, "../../../plugins/visualize");
  const source = await localPluginSource(directory);
  const consumer: PluginSource = {
    manifest: {
      id: "test.skills-client",
      name: "Skills consumer",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: [
        "yomni.skills.read",
        "yomni.storage.read",
        "yomni.agent-tools.read",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
      ],
      consumes: {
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
        tools: {
          contract: "yomni.agent-tools.execution",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        management: {
          contract: "yomni.agent-tools.management",
          apiVersion: 1,
          autoBind: true,
        },
        toolCatalog: {
          contract: "yomni.agent-tools.catalog",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    load: async () => ({
      activate: async (host) => {
        skills = new SkillsClient({
          catalog: host.services!.catalog!,
          instructions: host.services!.instructions!,
        });
        tools = new AgentToolsClient({
          catalog: host.services!.toolCatalog!,
          execution: host.services!.tools!,
          management: host.services!.management!,
        });
      },
    }),
  };
  const directoryGrants = new DirectoryGrantRegistry(async (owner) => {
    const path = join(root, "storage", owner);
    await mkdir(path, { recursive: true });
    return path;
  });
  const sources = [
    directoryGrantsSource(directoryGrants),
    ...(await conversationOwnerSources({ history: true })),
    desktopDataSource,
    nativeBrowserSource(),
    conversationClientSource((client) => {
      conversations = client;
    }),
    await localPluginSource(
      join(import.meta.dirname, "../../../plugins/workspaces"),
    ),
    await localPluginSource(
      join(import.meta.dirname, "../../../plugins/conversation-workspaces"),
    ),
    await localPluginSource(
      join(import.meta.dirname, "../../../plugins/conversation-views"),
    ),
    await localPluginSource(
      join(import.meta.dirname, "../../../plugins/skills"),
    ),
    await localPluginSource(
      join(import.meta.dirname, "../../../plugins/agent-tools"),
    ),
    source,
    consumer,
  ];
  const composition = join(root, "defaults.yml");
  await writeFile(
    composition,
    JSON.stringify({
      version: 1,
      profiles: {
        default: {
          plugins: Object.fromEntries(
            sources.map((source) => [source.manifest.id, { enabled: true }]),
          ),
        },
      },
    }),
  );
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    [],
    {
      defaultComposition: composition,
      embeddedSources: sources,
      directoryGrants,
    },
  );
  cleanups.push(async () => {
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  await service.initialize();
  const conversation = await conversations.create("one"),
    context = {
      projectId: "one",
      sessionId: conversation.id,
      runId: "actual-visualization-run",
      signal: new AbortController().signal,
    };
  expect(
    service
      .list("one")
      .plugins.find((item) => item.manifest.id === "yomni.visualize"),
    JSON.stringify(
      service.list("one").plugins.map((item) => ({
        id: item.manifest.id,
        state: item.state,
        error: item.error,
      })),
    ),
  ).toMatchObject({ state: "active", effectiveEnabled: true });
  expect(
    service
      .uiList("one")
      .some(
        (item) =>
          item.owner === "yomni.visualize" &&
          item.contentDirective === "visualize",
      ),
  ).toBe(true);
  await tools.setApprovalMode("full");
  const executor = await tools.openExecutor(context);
  try {
    expect(
      executor
        .catalog()
        .filter((tool) => tool.id.startsWith("ui_"))
        .map((tool) => tool.id)
        .sort(),
    ).toEqual(["ui_preview", "ui_publish", "ui_read"]);
    for (const id of ["visualize", "yomni.visualize.visualize"]) {
      const result = await skills
        .withScope(context)
        .read(id, undefined, {}, { runId: context.runId });
      expect(result).toContain("ui_preview");
      expect(result).toContain("ui_publish");
      expect(result).toContain("tweak.md");
      expect(result).toContain("calendar.md");
    }
    for (const path of [
      "tweak.md",
      "widgets/calendar.md",
      "examples/calendar.html",
    ])
      expect(
        await skills
          .withScope(context)
          .resource(
            "visualize",
            path,
            0,
            undefined,
            {},
            { runId: context.runId },
          ),
      ).toMatchObject({
        content: await readFile(
          join(directory, "skills/visualize", path),
          "utf8",
        ),
      });
    await service.setEnabled("yomni.visualize", false);
    expect(
      service.uiList("one").some((item) => item.owner === "yomni.visualize"),
    ).toBe(false);
    await expect(
      skills
        .withScope(context)
        .read("visualize", undefined, {}, { runId: context.runId }),
    ).rejects.toThrow(/unavailable|disabled|not available/i);
  } finally {
    await executor.close();
  }
});

it("imports a standalone skill through its owner, reads current bytes on demand and retains a scoped disable", async () => {
  const h = await fixture(),
    directory = join(h.root, "review");
  await mkdir(directory);
  const header = "---\nname: Review\ndescription: Review code carefully\n---\n";
  await writeFile(join(directory, "SKILL.md"), header + "Initial instructions");
  const client = h.skills();
  await client.addRoot(h.root);
  const entry = (await client.list()).find((item) => item.name === "Review")!;
  await writeFile(join(directory, "SKILL.md"), header + "Updated instructions");
  expect(await client.read(entry.id)).toContain("Updated instructions");
  await client.setEnabled([entry.id], false);
  expect(
    (await client.list()).find((item) => item.id === entry.id)?.enabled,
  ).toBe(false);
  await expect(client.read(entry.id)).rejects.toThrow(/unavailable/);
});
it("exposes reviewed Markdown resources through the skill owner without registering a fake executable plugin", async () => {
  const h = await fixture(),
    directory = join(h.root, "find-skills");
  await mkdir(directory);
  await writeFile(
    join(directory, "SKILL.md"),
    "---\nname: find-skills\ndescription: Find a useful skill\n---\nUse the skill list first.",
  );
  const client = h.skills(),
    plan = (await client.resolve({ source: directory })).plans![0]!,
    installed = await client.install(plan.id);
  expect(await client.read(installed.skillId)).toContain(
    "Use the skill list first.",
  );
  expect(
    h.runtime.list().some((entry) => entry.manifest.kind === "skill"),
  ).toBe(false);
});
it("uses directory fallback metadata and rejects an oversized explicit import", async () => {
  const h = await fixture(),
    directory = join(h.root, "fallback");
  await mkdir(directory);
  const path = join(directory, "SKILL.md");
  await writeFile(path, "No front matter");
  const client = h.skills();
  await client.addRoot(directory);
  expect(
    (await client.list()).find((item) => item.name === "fallback"),
  ).toBeTruthy();
  const documentLimit = 64 * 1024;
  await writeFile(path, "x".repeat(documentLimit));
  await expect(client.resolve({ source: path })).resolves.toMatchObject({
    kind: "plans",
  });
  await writeFile(path, "x".repeat(documentLimit + 1));
  await expect(client.resolve({ source: path })).rejects.toThrow("64 KB");
});
