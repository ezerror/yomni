import { ExecutionResources } from "../src/main/services/execution-resources";
import {
  mkdtemp,
  writeFile,
  readFile,
  rm,
  mkdir,
  readdir,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { AgentLoop } from "./fixtures/default-agent";
import { ToolRegistry, ToolExecutor } from "@anypal/agent-host";
import { type ModelAdapter } from "@anypal/contracts";
import { PluginService } from "../src/main/plugins/plugin-service";
import { AttachmentService } from "../src/main/extensions/attachment-service";
import { SkillInstaller } from "../src/main/extensions/skill-installer";
import { ExtensionTools } from "../src/main/extensions/extension-tools";
import { McpService } from "../src/main/mcp/mcp-service";
import { ConversationService } from "../src/main/services/conversation-service";
import { JsonConversationRepository } from "../src/main/infrastructure/json-conversation-repository";
import { skillZip, traversalZip } from "./fixtures/skill-packages";
import { modelMessages } from "./fixtures/default-agent";

const roots: string[] = [];
const services: PluginService[] = [];
/** Project layers need a directory to live in, so scopes point at real paths. */
const projectScopes = (root: string) =>
  ["project", "other"].map((id) => ({ id, path: join(root, id) }));
afterEach(async () => {
  for (const service of services.splice(0)) await service.close();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "df-install-"));
  roots.push(root);
  const registry = new ToolRegistry();
  const plugins = new PluginService(
    join(root, "plugins.json"),
    join(root, "storage"),
    registry,
    [],
    { workspaces: new ExecutionResources(() => projectScopes(root)) },
  );
  services.push(plugins);
  await plugins.initialize();
  const attachments = new AttachmentService(join(root, "attachments"));
  const installer = new SkillInstaller(
    join(root, "skills"),
    plugins,
    attachments,
  );
  const conversations = new ConversationService(
    new JsonConversationRepository(join(root, "sessions")),
  );
  const conversation = await conversations.create("project");
  const context = {
    sessionId: conversation.id,
    projectId: "project",
    runId: "run" as import("@anypal/contracts").RunId,
    signal: new AbortController().signal,
  };
  const extensions = new ExtensionTools(
    installer,
    attachments,
    plugins,
    new McpService(registry, plugins.config),
    conversations,
  );
  extensions.register(registry);
  return {
    root,
    registry,
    plugins,
    attachments,
    installer,
    context,
    conversations,
    conversation,
    extensions,
  };
}
it("installs the complete ZIP, loads resources immediately, survives source removal/restart, and reports duplicates", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  const resolved = await h.installer.resolve(
    { attachmentId: attachment.id },
    h.context.signal,
  );
  expect(resolved.plans).toHaveLength(1);
  const installed = await h.installer.install(
    resolved.plans![0]!.id,
    "project",
    h.context.signal,
  );
  expect(installed.status).toBe("installed");
  expect(
    await readFile(join(installed.rootPath, "references/guide.txt"), "utf8"),
  ).toBe("bundle reference evidence");
  const output = await promisify(execFile)(process.execPath, [
    join(installed.rootPath, "scripts/check.cjs"),
  ]);
  expect(output.stdout.trim()).toBe("skill script verified");
  const executor = new ToolExecutor(h.registry, async () => true);
  expect(
    await executor.execute(
      {
        id: "load",
        name: "skill_execute",
        input: { skill: resolved.plans![0]!.invocationId },
      },
      h.context,
    ),
  ).toContain(await realpath(installed.rootPath));
  const resource = await h.registry
    .get("skill_resource_read")!
    .contribution.execute(
      {
        skillId: resolved.plans![0]!.invocationId,
        path: "references/guide.txt",
      },
      h.context,
    );
  expect(resource).toMatchObject({ content: "bundle reference evidence" });
  const again = await h.installer.resolve(
    { attachmentId: attachment.id },
    h.context.signal,
  );
  expect(
    (
      await h.installer.install(
        again.plans![0]!.id,
        "project",
        h.context.signal,
      )
    ).status,
  ).toBe("already_installed");
  await rm(join(h.root, "attachments"), { recursive: true });
  await h.plugins.close();
  const restarted = new PluginService(
    join(h.root, "plugins.json"),
    join(h.root, "storage"),
    new ToolRegistry(),
    [],
    { workspaces: new ExecutionResources(() => projectScopes(h.root)) },
  );
  services.push(restarted);
  await restarted.initialize();
  expect(restarted.list("project").plugins[0]).toMatchObject({
    state: "active",
    effectiveEnabled: true,
  });
  expect(restarted.list("project").plugins[0]!.skills[0]!.invocationId).toBe(
    resolved.plans![0]!.invocationId,
  );
  expect(restarted.list("other").plugins).toEqual([]);
});
it("rejects traversal, invalid packages and aborted installs without registering partial skills", async () => {
  const h = await setup();
  const bad = await h.attachments.upload(
    "bad.zip",
    Buffer.from(traversalZip, "base64"),
  );
  await expect(
    h.installer.resolve({ attachmentId: bad.id }, h.context.signal),
  ).rejects.toThrow();
  expect(h.plugins.list("project").plugins).toHaveLength(0);
  expect(await readdir(join(h.root, "skills/staging"))).toEqual([]);
  const md = await h.attachments.upload(
    "bad.md",
    Buffer.from("---\nname: bad\nmissing closing front matter"),
  );
  await expect(
    h.installer.resolve({ attachmentId: md.id }, h.context.signal),
  ).rejects.toThrow("front matter");
  const valid = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  const plan = await h.installer.resolve(
    { attachmentId: valid.id },
    h.context.signal,
  );
  await expect(
    h.installer.install(plan.plans![0]!.id, "project", AbortSignal.abort()),
  ).rejects.toThrow();
  expect(h.plugins.list("project").plugins).toHaveLength(0);
});
it("supports local SKILL.md with sibling resources and a standalone uploaded Markdown", async () => {
  const h = await setup();
  const source = join(h.root, "source");
  await mkdir(source);
  const body = "---\nname: Local\ndescription: local demo\n---\nRead guide.txt";
  await writeFile(join(source, "SKILL.md"), body);
  await writeFile(join(source, "guide.txt"), "guide");
  const resolved = await h.installer.resolve(
    { source: join(source, "SKILL.md") },
    h.context.signal,
  );
  const result = await h.installer.install(
    resolved.plans![0]!.id,
    null,
    h.context.signal,
  );
  await rm(source, { recursive: true });
  expect(await readFile(join(result.rootPath, "guide.txt"), "utf8")).toBe(
    "guide",
  );
  const md = await h.attachments.upload("local.md", Buffer.from(body));
  expect(
    (await h.installer.resolve({ attachmentId: md.id }, h.context.signal))
      .plans?.[0]?.name,
  ).toBe("Local");
});
it("persists attachment metadata without injecting binary contents and restricts reads to the conversation", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "config.json",
    Buffer.from('{"hello":true}'),
  );
  const message = {
    id: "user",
    role: "user" as const,
    content: "分析这个文件，不安装",
    createdAt: new Date().toISOString(),
    attachments: [attachment],
  };
  await new JsonConversationRepository(join(h.root, "sessions")).save({
    ...h.conversation,
    messages: [message],
  });
  const executor = new ToolExecutor(
    h.registry,
    async () => true,
    new Set(["pal.storage.read", "pal.storage.write", "pal.network.fetch"]),
  );
  expect(
    await executor.execute(
      {
        id: "read",
        name: "attachment_read",
        input: { attachmentId: attachment.id },
      },
      h.context,
    ),
  ).toContain("hello");
  expect(
    await executor.execute(
      {
        id: "wrong",
        name: "attachment_read",
        input: { attachmentId: attachment.id },
      },
      { ...h.context, projectId: "other" },
    ),
  ).toContain("not part");
  const prompt = await modelMessages([message]);
  expect(prompt[1]!.content).toContain(attachment.id);
  expect(prompt[1]!.content).not.toContain('"hello":true');
  expect(h.plugins.list("project").plugins).toEqual([]);
  const saved = await h.conversations.get(h.conversation.id);
  expect(saved?.messages[0]?.attachments).toEqual([attachment]);
});
it("the same agent loop resolves, installs and sees the new skill in its next model request", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  await new JsonConversationRepository(join(h.root, "sessions")).save({
    ...h.conversation,
    messages: [
      {
        id: "u",
        role: "user",
        content: "Install and use",
        createdAt: "",
        attachments: [attachment],
      },
    ],
  });
  const executor = new ToolExecutor(
    h.registry,
    async () => true,
    new Set(["pal.storage.read", "pal.storage.write", "pal.network.fetch"]),
  );
  let step = 0;
  const model: ModelAdapter = {
    async *stream(request) {
      const results = request.messages.filter((m) => m.role === "tool");
      if (step++ === 0) {
        yield {
          type: "tool-call",
          id: "resolve",
          name: "extensions_manage",
          input: {
            action: "resolve",
            attachmentId: attachment.id,
            kind: "skill",
          },
        };
      } else if (step === 2) {
        const result = JSON.parse(results.at(-1)!.content);
        yield {
          type: "tool-call",
          id: "install",
          name: "extensions_manage",
          input: { action: "install", planId: result.plans[0].id },
        };
      } else if (step === 3) {
        expect(request.tools.some((tool) => tool.id === "skill_execute")).toBe(
          true,
        );
        const result = JSON.parse(results.at(-1)!.content);
        yield {
          type: "tool-call",
          id: "load",
          name: "skill_execute",
          input: { skill: result.skillId },
        };
      } else {
        expect(results.at(-1)!.content).toContain("references/guide.txt");
        yield { type: "text-delta", text: "Skill loaded, continuing the task" };
      }
      yield { type: "completed" };
    },
  };
  const events = [];
  for await (const event of new AgentLoop({ model, executor }).run({
    ...h.context,
    messages: (await h.conversations.get(h.conversation.id))!.messages,
    tools: [],
  }))
    events.push(event);
  expect(step).toBe(4);
  expect(events.some((event) => event.type === "text-delta")).toBe(true);
});

it("rolls back package files and registration if activation fails", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  const resolved = await h.installer.resolve(
    { attachmentId: attachment.id },
    h.context.signal,
  );
  vi.spyOn(h.plugins, "setEnabled").mockRejectedValueOnce(
    new Error("activation failed"),
  );
  await expect(
    h.installer.install(resolved.plans![0]!.id, "project", h.context.signal),
  ).rejects.toThrow("activation failed");
  expect(h.plugins.list("project").plugins).toEqual([]);
  expect(await readdir(join(h.root, "project/.pal/skills"))).toEqual([]);
  expect(await readdir(join(h.root, "skills/staging"))).toEqual([]);
});
it("detects a modified staged package before activation", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  const resolved = await h.installer.resolve(
    { attachmentId: attachment.id },
    h.context.signal,
  );
  const plan = resolved.plans![0]!;
  await writeFile(
    join(h.root, "skills/staging", plan.id, "references/guide.txt"),
    "changed",
  );
  await expect(
    h.installer.install(plan.id, "project", h.context.signal),
  ).rejects.toThrow("Staged package changed");
  expect(h.plugins.list("project").plugins).toEqual([]);
});
it("resolves a GitHub repository and a webpage candidate without automatically installing", async () => {
  const h = await setup();
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    urls.push(String(input));
    return String(input).includes("codeload.github.com")
      ? new Response(Buffer.from(skillZip, "base64"))
      : new Response(
          '<html><a href="https://github.com/test/repo">Skill repository</a></html>',
        );
  }) as typeof fetch;
  try {
    const webpage = await h.installer.resolve(
      { source: "https://example.com/skill" },
      h.context.signal,
    );
    expect(webpage.kind).toBe("webpage");
    expect(webpage.candidates).toEqual(["https://github.com/test/repo"]);
    expect(h.plugins.list("project").plugins).toEqual([]);
    const resolved = await h.installer.resolve(
      { source: "https://github.com/test/repo/tree/main" },
      h.context.signal,
    );
    expect(urls.at(-1)).toBe("https://codeload.github.com/test/repo/zip/main");
    const shorthand = await h.installer.resolve(
      { source: `test/repo@${resolved.plans![0]!.name}` },
      h.context.signal,
    );
    expect(shorthand.plans).toHaveLength(1);
    expect(shorthand.plans![0]!.name).toBe(resolved.plans![0]!.name);
    expect(urls.at(-1)).toBe("https://codeload.github.com/test/repo/zip/HEAD");
    await expect(
      h.installer.resolve({ source: "test/repo@missing" }, h.context.signal),
    ).rejects.toThrow("not found in repository");
    expect(
      (
        await h.installer.install(
          resolved.plans![0]!.id,
          "project",
          h.context.signal,
        )
      ).status,
    ).toBe("installed");
  } finally {
    globalThis.fetch = original;
  }
});

it("manual imports stay disabled until enabled, and overlapping source directories are rejected", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  const plan = (
    await h.installer.resolve({ attachmentId: attachment.id }, h.context.signal)
  ).plans![0]!;
  const result = await h.installer.install(
    plan.id,
    "project",
    h.context.signal,
    "disabled",
  );
  expect(h.plugins.list("project").plugins[0]?.effectiveEnabled).toBe(false);
  await h.extensions.execute(
    { action: "enable", skillId: result.skillId },
    h.context,
  );
  expect(h.plugins.list("project").plugins[0]?.state).toBe("active");
  await writeFile(
    join(h.root, "SKILL.md"),
    "---\nname: Parent\ndescription: Parent\n---\nInstructions",
  );
  await expect(
    h.installer.resolve({ source: h.root }, h.context.signal),
  ).rejects.toThrow("contains the installation directory");
});
