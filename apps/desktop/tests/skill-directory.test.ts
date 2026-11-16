import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { installRemoteWorkspaceTransport } from "@yomni/plugin-sdk/workspace-transport";
import { createSkillSource } from "@yomni/plugin-sdk/skill-source";
import type { PluginSource } from "@yomni/plugin-host";
import { extensionOwnerFixture } from "./fixtures/extension-owner";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function setup(sources: readonly PluginSource[] = []) {
  const root = await mkdtemp(join(tmpdir(), "yomni-skill-discovery-")),
    h = await extensionOwnerFixture(root, { sources });
  cleanups.push(async () => {
    await h.close();
    await rm(root, { recursive: true, force: true });
  });
  const global = join(root, "global");
  await mkdir(global);
  const client = h.skills();
  await client.addRoot(global);
  return { ...h, root, global, client };
}
async function skill(path: string, name: string, body = "Instructions") {
  await mkdir(path, { recursive: true });
  await writeFile(
    join(path, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${name} guidance\n---\n${body}`,
  );
  return path;
}

it("keeps global skills available in projectless or offline-workspace scopes without probing remote project directories", async () => {
  const h = await setup();
  await skill(join(h.global, "review"), "local-review", "Local guidance");
  const file = vi.fn(async () => {
    throw new Error("Offline");
  });
  const off = installRemoteWorkspaceTransport({
    connected: () => false,
    file,
    spawn() {
      throw new Error("Unexpected spawn");
    },
    async pty() {
      throw new Error("Unexpected terminal");
    },
  });
  cleanups.push(async () => off());
  for (const projectId of [undefined, "offline-project"]) {
    const client = h.client.withScope(projectId ? { projectId } : {});
    expect(await client.read("review")).toContain("Local guidance");
  }
  expect(file).not.toHaveBeenCalled();
});
it("retains distinct directory invocation IDs for duplicate display names and discovers nested metadata fallbacks", async () => {
  const h = await setup();
  await skill(join(h.global, "first"), "Same", "FIRST");
  await skill(join(h.global, "second"), "Same", "SECOND");
  await skill(join(h.global, "group", "inner"), "Nested", "NESTED");
  await mkdir(join(h.global, "fallback"));
  await writeFile(join(h.global, "fallback", "SKILL.md"), "No front matter");
  const entries = await h.client.list();
  expect(entries.filter((item) => item.name === "Same")).toHaveLength(2);
  expect(await h.client.read("first")).toContain("FIRST");
  expect(await h.client.read("second")).toContain("SECOND");
  expect(await h.client.read("group/inner")).toContain("NESTED");
  expect(entries.find((item) => item.invocationId === "fallback")?.name).toBe(
    "fallback",
  );
});
it("follows CLI directory links, ignores unresolved native staging and does not evaluate scripts", async () => {
  const h = await setup(),
    actual = await skill(join(h.root, "actual"), "Linked", "LINKED");
  await writeFile(
    join(actual, "index.cjs"),
    'throw new Error("Must never execute")',
  );
  await symlink(
    actual,
    join(h.global, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await skill(join(h.global, "staging", "unapproved"), "Unapproved");
  await skill(join(h.global, "installed", "managed"), "Managed");
  const entries = await h.client.list();
  expect(entries.some((item) => item.invocationId === "linked")).toBe(true);
  expect(
    entries.some((item) =>
      ["staging/unapproved", "installed/managed"].includes(item.invocationId),
    ),
  ).toBe(false);
  expect(await h.client.read("linked")).toContain("LINKED");
});
it("reads refreshed instructions as unescaped text and recovers invalid or removed discovery files", async () => {
  const h = await setup(),
    directory = await skill(
      join(h.global, "review"),
      "Review",
      "<instructions>& exact text",
    );
  const before = (await h.client.list()).find(
    (item) => item.invocationId === "review",
  )!;
  expect(await h.client.read(before.id)).toContain(
    "<instructions>& exact text",
  );
  await writeFile(join(directory, "SKILL.md"), "---\nname: broken");
  expect((await h.client.list()).some((item) => item.id === before.id)).toBe(
    false,
  );
  await skill(directory, "Updated", "UPDATED");
  expect(await h.client.read(before.id)).toContain("UPDATED");
  await expect(h.client.read(before.id, before.revision)).rejects.toThrow(
    /changed/,
  );
  await rm(directory, { recursive: true });
  expect((await h.client.list()).some((item) => item.id === before.id)).toBe(
    false,
  );
});
it("keeps enablement in owner preferences, ignores file switches and preserves it across restart", async () => {
  const h = await setup(),
    directory = await skill(join(h.global, "review"), "Review");
  await writeFile(
    join(directory, "SKILL.md"),
    "---\nname: Review\ndescription: Review\nenabled: false\n---\nBODY",
  );
  const entry = (await h.client.list()).find(
    (item) => item.invocationId === "review",
  )!;
  expect(entry.enabled).toBe(true);
  await h.client.setEnabled([entry.id], false);
  await h.restart(["yomni.skills"]);
  expect(
    (await h.client.list()).find((item) => item.id === entry.id)?.enabled,
  ).toBe(false);
  expect(await readFile(join(directory, "SKILL.md"), "utf8")).toContain(
    "enabled: false",
  );
  await h.client.setEnabled([entry.id], true);
  expect(await h.client.read(entry.id)).toContain("BODY");
});
it("uses the later global root for duplicate invocations and does not fall back when its winning copy is disabled", async () => {
  const h = await setup();
  await skill(join(h.global, "review"), "Review", "FIRST");
  const later = join(h.root, "later");
  await skill(join(later, "review"), "Review", "LATER");
  await h.client.addRoot(later);
  expect(await h.client.read("review")).toContain("LATER");
  const winner = (await h.client.list()).find(
    (item) => item.invocationId === "review" && !item.shadowed,
  )!;
  await h.client.setEnabled([winner.id], false);
  await expect(h.client.read("review")).rejects.toThrow(/unavailable/);
  await h.restart(["yomni.skills"]);
  await expect(h.client.read("review")).rejects.toThrow(/unavailable/);
});
it("keeps workspace overrides local and refreshes a session's resources before the next skill read", async () => {
  const h = await setup();
  await skill(join(h.global, "review"), "Review", "GLOBAL");
  const a = await h.resources.allocate(),
    b = await h.resources.allocate();
  await skill(join(a.path, ".agents/skills/review"), "Review", "A");
  await skill(join(b.path, ".yomni/skills/review"), "Review", "B");
  const ac = h.client.withScope({ sessionId: "a" }),
    bc = h.client.withScope({ sessionId: "b" });
  expect(
    await ac.read("review", undefined, { workspaceResource: a.id }),
  ).toContain("A");
  expect(
    await bc.read("review", undefined, { workspaceResource: b.id }),
  ).toContain("B");
  const own = (await ac.list({ workspaceResource: a.id })).find(
    (item) => item.invocationId === "review" && !item.shadowed,
  )!;
  await ac.setEnabled([own.id], false, { sessionId: "a" });
  await expect(
    ac.read("review", undefined, { workspaceResource: a.id }),
  ).rejects.toThrow(/unavailable/);
  expect(
    await bc.read("review", undefined, { workspaceResource: b.id }),
  ).toContain("B");
  expect(await h.client.read("review")).toContain("GLOBAL");
});
it("selects a user copy over a static provider and restores the provider after explicit root removal", async () => {
  const metadata = {
    id: "example.skills.review",
    invocationId: "review",
    name: "Review",
    description: "Review guidance",
  };
  const source: PluginSource = {
    manifest: {
      id: "example.skills",
      name: "Skill source",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.storage.read"],
      declarations: {},
      skills: [metadata],
      provides: {
        "example.skills.source": {
          contract: "yomni.skills.source",
          apiVersion: 1,
        },
      },
    },
    load: async () => ({
      activate: async (host) => ({
        services: {
          "example.skills.source": createSkillSource(
            host,
            [{ ...metadata, read: async () => "PROVIDER" }],
            "1",
          ),
        },
      }),
    }),
  };
  const h = await setup([source]);
  await skill(join(h.global, "review"), "Review", "USER");
  expect(await h.client.read("review")).toContain("USER");
  const root = (await h.client.roots()).find((item) => item.path === h.global)!;
  await h.client.removeRoot(root.id);
  expect(await h.client.read("review")).toContain("PROVIDER");
  expect((await h.client.list()).some((item) => item.id === metadata.id)).toBe(
    true,
  );
});
