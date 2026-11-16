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
import {
  AgentLoop,
  modelMessages,
} from "../../../tools/test-fixtures/default-agent";
import type { ModelAdapter, RunId } from "@yomni/contracts";
import { extensionOwnerFixture } from "./fixtures/extension-owner";
import { skillZip, traversalZip } from "./fixtures/skill-packages";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "yomni-extension-owner-"));
  const h = await extensionOwnerFixture(root);
  cleanups.push(async () => {
    await h.close();
    await rm(root, { recursive: true, force: true });
  });
  const conversation = await h.conversations.create("project");
  const resource = await h.resources.allocate();
  await h.domainClient.setWorkspaceBinding(conversation.id, "project", {
    resourceId: resource.id,
    path: resource.path,
  });
  const context = {
    projectId: "project",
    sessionId: conversation.id,
    runId: "run" as RunId,
    signal: new AbortController().signal,
  };
  const skills = h.skills(context),
    globalSkills = h.skills();
  const discovery = { workspaceResource: resource.id };
  return {
    ...h,
    root,
    conversation,
    resource,
    context,
    skills,
    globalSkills,
    discovery,
    list: () => skills.list(discovery),
    install: (id: string, activation: "enable" | "disabled" = "enable") =>
      skills.install(id, { ...discovery, activation }),
    directory: (invocation: string) =>
      join(resource.path, ".yomni", "skills", invocation),
  };
}
it("installs the complete ZIP, loads resources immediately, survives source removal/restart, and reports duplicates", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  const resolved = await h.skills.resolve({ attachmentId: attachment.id });
  expect(resolved.plans).toHaveLength(1);
  const plan = resolved.plans![0]!,
    installed = await h.install(plan.id),
    directory = h.directory(plan.invocationId);
  expect(installed.status).toBe("installed");
  expect(await readFile(join(directory, "references/guide.txt"), "utf8")).toBe(
    "bundle reference evidence",
  );
  const output = await promisify(execFile)(process.execPath, [
    join(directory, "scripts/check.cjs"),
  ]);
  expect(output.stdout.trim()).toBe("skill script verified");
  expect(
    await h.invoke(
      {
        id: "load",
        name: "skill_execute",
        input: { skill: plan.invocationId },
      },
      h.context,
    ),
  ).toContain("references/guide.txt");
  expect(
    await h.skills.resource(
      installed.skillId,
      "references/guide.txt",
      0,
      undefined,
      h.discovery,
    ),
  ).toMatchObject({ content: "bundle reference evidence" });
  const again = await h.skills.resolve({ attachmentId: attachment.id });
  expect((await h.install(again.plans![0]!.id)).status).toBe(
    "already_installed",
  );
  await h.attachments.remove([attachment.id]);
  await h.restart(["yomni.skills"]);
  expect(
    (await h.list()).find((item) => item.id === installed.skillId),
  ).toMatchObject({ enabled: true, invocationId: plan.invocationId });
  expect(
    (await h.skills.withScope({ projectId: "other" }).list()).some(
      (item) => item.id === installed.skillId,
    ),
  ).toBe(false);
});
it("rejects traversal, invalid packages and aborted installs without registering partial skills", async () => {
  const h = await setup();
  const bad = await h.attachments.upload(
    "bad.zip",
    Buffer.from(traversalZip, "base64"),
  );
  await expect(h.skills.resolve({ attachmentId: bad.id })).rejects.toThrow();
  expect(await readdir(join(h.root, "yomni.skills", "staging"))).toEqual([]);
  const md = await h.attachments.upload(
    "bad.md",
    Buffer.from("---\nname: bad\nmissing closing front matter"),
  );
  await expect(h.skills.resolve({ attachmentId: md.id })).rejects.toThrow(
    "front matter",
  );
  const good = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  const plan = (await h.skills.resolve({ attachmentId: good.id })).plans![0]!;
  await expect(
    h.skills
      .withScope({ ...h.context, signal: AbortSignal.abort() })
      .install(plan.id, h.discovery),
  ).rejects.toThrow();
  expect(
    (await h.list()).some((item) => item.invocationId === plan.invocationId),
  ).toBe(false);
});
it("supports local SKILL.md with sibling resources and a standalone uploaded Markdown", async () => {
  const h = await setup();
  const source = join(h.root, "source");
  await mkdir(source);
  const body = "---\nname: Local\ndescription: local demo\n---\nRead guide.txt";
  await writeFile(join(source, "SKILL.md"), body);
  await writeFile(join(source, "guide.txt"), "guide");
  const plan = (
    await h.globalSkills.resolve({ source: join(source, "SKILL.md") })
  ).plans![0]!;
  const installed = await h.globalSkills.install(plan.id);
  await rm(source, { recursive: true });
  expect(
    await h.globalSkills.resource(installed.skillId, "guide.txt"),
  ).toMatchObject({ content: "guide" });
  const md = await h.attachments.upload("local.md", Buffer.from(body));
  expect(
    (await h.skills.resolve({ attachmentId: md.id })).plans?.[0]?.name,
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
    content: "Analyze this file",
    createdAt: new Date().toISOString(),
    attachments: [attachment],
  };
  await h.conversations.appendMessage(h.conversation.id, message);
  expect(
    await h.invoke(
      {
        id: "read",
        name: "attachment_read",
        input: { attachmentId: attachment.id },
      },
      h.context,
    ),
  ).toContain("hello");
  expect(
    await h.invoke(
      {
        id: "wrong",
        name: "attachment_read",
        input: { attachmentId: attachment.id },
      },
      { ...h.context, projectId: "other" },
    ),
  ).toMatch(/current conversation|attachment from this conversation/);
  const prompt = await modelMessages([message]);
  expect(prompt[1]!.content).toContain(attachment.id);
  expect(prompt[1]!.content).not.toContain('"hello":true');
  expect(
    (await h.conversations.get(h.conversation.id))?.messages[0]?.attachments,
  ).toEqual([attachment]);
});
it("the same agent loop resolves, installs and sees the new skill in its next model request", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  await h.conversations.appendMessage(h.conversation.id, {
    id: "u",
    role: "user",
    content: "Install and use",
    createdAt: new Date().toISOString(),
    attachments: [attachment],
  });
  const executor = await h.manager.openExecutor(h.context);
  let step = 0;
  const model: ModelAdapter = {
    async *stream(request) {
      const results = request.messages.filter((m) => m.role === "tool");
      if (step++ === 0)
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
      else if (step === 2) {
        const result = JSON.parse(results.at(-1)!.content);
        yield {
          type: "tool-call",
          id: "install",
          name: "extensions_manage",
          input: { action: "install", planId: result.plans[0].id },
        };
      } else if (step === 3) {
        expect(request.tools.some((t) => t.id === "skill_execute")).toBe(true);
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
  try {
    for await (const event of new AgentLoop({ model, executor }).run({
      ...h.context,
      messages: (await h.conversations.get(h.conversation.id))!.messages,
      tools: [],
    }))
      events.push(event);
  } finally {
    await executor.close();
  }
  expect(step).toBe(4);
  expect(events.some((event) => event.type === "text-delta")).toBe(true);
});
it("rolls back copied package files when the owner's durable preference commit fails", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  const plan = (await h.skills.resolve({ attachmentId: attachment.id }))
    .plans![0]!;
  await mkdir(join(h.root, "yomni.skills", "catalog.json"));
  await expect(h.install(plan.id)).rejects.toThrow();
  expect(await readdir(join(h.resource.path, ".yomni", "skills"))).toEqual([]);
  expect(await readdir(join(h.root, "yomni.skills", "staging"))).toEqual([]);
});
it("detects a modified staged package before committing installation", async () => {
  const h = await setup();
  const attachment = await h.attachments.upload(
    "demo.zip",
    Buffer.from(skillZip, "base64"),
  );
  const plan = (await h.skills.resolve({ attachmentId: attachment.id }))
    .plans![0]!;
  await writeFile(
    join(h.root, "yomni.skills", "staging", plan.id, "references/guide.txt"),
    "changed",
  );
  await expect(h.install(plan.id)).rejects.toThrow(/Staged.*changed/);
  expect(
    (await h.list()).some((item) => item.invocationId === plan.invocationId),
  ).toBe(false);
});
it("resolves repository and webpage candidates without automatically installing", async () => {
  const h = await setup();
  const original = globalThis.fetch,
    urls: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    urls.push(String(input));
    return String(input).includes("codeload.github.com")
      ? new Response(Buffer.from(skillZip, "base64"))
      : new Response(
          '<html><a href="https://github.com/test/repo">Skill repository</a></html>',
        );
  }) as typeof fetch;
  try {
    const webpage = await h.skills.resolve({
      source: "https://example.com/skill",
    });
    expect(webpage.kind).toBe("candidates");
    expect(webpage.candidates).toEqual(["https://github.com/test/repo"]);
    const resolved = await h.skills.resolve({
      source: "https://github.com/test/repo/tree/main",
    });
    expect(urls.at(-1)).toBe("https://codeload.github.com/test/repo/zip/main");
    const shorthand = await h.skills.resolve({
      source: `test/repo@${resolved.plans![0]!.name}`,
    });
    expect(shorthand.plans).toHaveLength(1);
    expect(urls.at(-1)).toBe("https://codeload.github.com/test/repo/zip/HEAD");
    await expect(
      h.skills.resolve({ source: "test/repo@missing" }),
    ).rejects.toThrow(/not found in repository|unambiguous skill name/);
    expect((await h.install(resolved.plans![0]!.id)).status).toBe("installed");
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
  const plan = (await h.skills.resolve({ attachmentId: attachment.id }))
    .plans![0]!;
  const result = await h.install(plan.id, "disabled");
  expect(
    (await h.list()).find((item) => item.id === result.skillId)?.enabled,
  ).toBe(false);
  expect(
    await h.invoke(
      {
        id: "enable",
        name: "extensions_manage",
        input: { action: "enable", skillId: result.skillId },
      },
      h.context,
    ),
  ).toContain('"enabled":true');
  expect(
    (await h.list()).find((item) => item.id === result.skillId)?.enabled,
  ).toBe(true);
  await writeFile(
    join(h.root, "SKILL.md"),
    "---\nname: Parent\ndescription: Parent\n---\nInstructions",
  );
  await expect(h.skills.resolve({ source: h.root })).rejects.toThrow(
    /installation directory|overlap|owner storage/i,
  );
});
