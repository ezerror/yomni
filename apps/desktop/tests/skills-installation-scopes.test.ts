import { afterEach, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { extensionOwnerFixture } from "./fixtures/extension-owner";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-skill-scopes-")),
    owner = await extensionOwnerFixture(root);
  cleanups.push(async () => {
    await owner.close();
    await rm(root, { recursive: true, force: true });
  });
  const source = join(root, "source", "review"),
    body =
      "---\nname: review\ndescription: Review instructions\n---\nReview the requested task.";
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "SKILL.md"), body);
  return { ...owner, root, source, body };
}
it("installs into selected resource directories and isolates project and projectless session registrations", async () => {
  const h = await fixture(),
    project = await h.resources.allocate(),
    a = await h.resources.allocate(),
    b = await h.resources.allocate();
  const global = h.skills(),
    scoped = h.skills({ projectId: "p" });
  const plan = async () =>
    (await global.resolve({ source: h.source })).plans![0]!;
  const localPlan = (await scoped.resolve({ source: h.source })).plans![0]!;
  const local = await scoped.install(localPlan.id, {
    workspaceResource: project.id,
  });
  expect(
    await readFile(join(project.path, ".yomni/skills/review/SKILL.md"), "utf8"),
  ).toBe(h.body);
  const common = await global.install((await plan()).id);
  expect((await global.list()).some((item) => item.id === common.skillId)).toBe(
    true,
  );
  expect((await global.list()).some((item) => item.id === local.skillId)).toBe(
    false,
  );
  await scoped.forget(local.skillId);
  expect(
    (await scoped.list({ workspaceResource: project.id })).some(
      (item) => item.id === local.skillId,
    ),
  ).toBe(false);
  const session = h.skills({ sessionId: "a" }),
    ownPlan = (await session.resolve({ source: h.source })).plans![0]!;
  const own = await session.install(ownPlan.id, { workspaceResource: a.id });
  expect(
    (await session.list({ workspaceResource: a.id })).some(
      (item) => item.id === own.skillId,
    ),
  ).toBe(true);
  expect(
    (await h.skills({ sessionId: "b" }).list({ workspaceResource: b.id })).some(
      (item) => item.id === own.skillId,
    ),
  ).toBe(false);
});
it("preserves a conflicting destination when installation fails", async () => {
  const h = await fixture(),
    workspace = await h.resources.allocate(),
    target = join(workspace.path, ".yomni/skills/review");
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "SKILL.md"), "Existing user file.");
  const client = h.skills({ projectId: "p" }),
    plan = (await client.resolve({ source: h.source })).plans![0]!;
  await expect(
    client.install(plan.id, { workspaceResource: workspace.id }),
  ).rejects.toThrow(/preserved|not overwritten/);
  expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe(
    "Existing user file.",
  );
});
it("keeps a disabled workspace copy from falling back to an enabled global copy after restart", async () => {
  const h = await fixture(),
    workspace = await h.resources.allocate();
  const global = h.skills(),
    plan = (await global.resolve({ source: h.source })).plans![0]!;
  await global.install(plan.id);
  const client = h.skills({ projectId: "p" }),
    local = (await client.resolve({ source: h.source })).plans![0]!;
  const installed = await client.install(local.id, {
    workspaceResource: workspace.id,
    activation: "disabled",
  });
  await h.restart(["yomni.skills"]);
  expect(
    (await client.list({ workspaceResource: workspace.id })).find(
      (item) => item.id === installed.skillId,
    ),
  ).toMatchObject({ enabled: false, scopeEnabled: false });
  await expect(
    client.read("review", undefined, { workspaceResource: workspace.id }),
  ).rejects.toThrow(/unavailable/);
  expect(await global.read("review")).toContain("Review the requested task");
});
it("stages the final commit beside an externally registered destination and records its immutable package hash", async () => {
  const h = await fixture(),
    target = await mkdtemp(join(process.cwd(), "artifacts/yomni-skill-volume-"));
  cleanups.push(() => rm(target, { recursive: true, force: true }));
  const resource = await h.resources.register({ path: target }),
    plan = (await h.skills().resolve({ source: h.source })).plans![0]!;
  await h.skills().install(plan.id, { workspaceResource: resource.id });
  expect(await readdir(join(target, ".yomni/skills"))).toEqual(["review"]);
  expect(
    await readFile(
      join(target, ".yomni/skills/review/.yomni-install.json"),
      "utf8",
    ),
  ).toContain(plan.hash);
});
