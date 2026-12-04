import { extractAttachmentText } from "../src/attachment-text";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { AttachmentService } from "../src/attachment-service";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-materials-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const scope = { owner: "plugin.canvas", projectId: "project" };
  return { root, scope, service: new AttachmentService(root, extractAttachmentText) };
}

test("independent materials retain host provenance across restart without a native message", async () => {
  const f = await fixture();
  const [material] = await f.service.uploadMaterials(f.scope, [
    { name: "source.txt", bytes: Buffer.from("Independent evidence") },
  ]);
  const restored = new AttachmentService(f.root, extractAttachmentText);
  expect(await restored.resolveMaterials(f.scope, [material!.id])).toEqual([
    material,
  ]);
  const result = await restored.extractMaterial(f.scope, material!.id);
  expect(result.text).toBe("Independent evidence");
  expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(result.attachment).not.toHaveProperty("path");
  await writeFile(join(f.root, material!.id, "data"), "Independent revision");
  expect(
    (await restored.extractMaterial(f.scope, material!.id)).revision,
  ).not.toBe(result.revision);
});

test("material IDs cannot authorize another plugin or project or ordinary attachments", async () => {
  const f = await fixture();
  const [material] = await f.service.uploadMaterials(f.scope, [
    { name: "source.txt", bytes: Buffer.from("source") },
  ]);
  for (const scope of [
    { ...f.scope, owner: "other" },
    { ...f.scope, projectId: "other" },
  ]) {
    await expect(
      f.service.resolveMaterials(scope, [material!.id]),
    ).rejects.toThrow("scope");
    await expect(
      f.service.extractMaterial(scope, material!.id),
    ).rejects.toThrow("scope");
  }
  const ordinary = await f.service.upload(
    "ordinary.txt",
    Buffer.from("ordinary"),
  );
  await expect(
    f.service.resolveMaterials(f.scope, [ordinary.id]),
  ).rejects.toThrow("scope");
  await expect(
    f.service.resolveMaterials(f.scope, [material!.id, material!.id]),
  ).rejects.toThrow("different");
  await expect(
    f.service.resolveMaterials(f.scope, ["../outside"]),
  ).rejects.toThrow("ID");
});

test("materials without a project retain their owner and resolve after restart", async () => {
  const f = await fixture();
  const scope = { owner: "plugin.canvas" };
  const [material] = await f.service.uploadMaterials(scope, [
    { name: "source.txt", bytes: Buffer.from("Projectless evidence") },
  ]);
  expect(
    JSON.parse(
      await readFile(
        join(f.root, material!.id, "material-source.json"),
        "utf8",
      ),
    ),
  ).toEqual({
    version: 1,
    owner: scope.owner,
    projectId: null,
  });
  const restored = new AttachmentService(f.root, extractAttachmentText);
  expect(await restored.resolveMaterials(scope, [material!.id])).toEqual([
    material,
  ]);
  expect((await restored.extractMaterial(scope, material!.id)).text).toBe(
    "Projectless evidence",
  );
});

test("partial material uploads roll back bytes and provenance together", async () => {
  const f = await fixture();
  await expect(
    f.service.uploadMaterials(f.scope, [
      { name: "valid.txt", bytes: Buffer.from("one") },
      { name: "../invalid.txt", bytes: Buffer.from("two") },
    ]),
  ).rejects.toThrow("filename");
  expect(await readdir(f.root)).toEqual([]);
});

test("material extraction rechecks source provenance after parsing", async () => {
  const f = await fixture();
  let id = "";
  const service = new AttachmentService(f.root, async (metadata) => {
    await writeFile(
      join(f.root, id, "material-source.json"),
      JSON.stringify({
        version: 1,
        owner: "other",
        projectId: f.scope.projectId,
      }),
    );
    return {
      attachment: metadata,
      text: "must not escape",
      revision: "a".repeat(64),
      format: "text",
      truncated: false,
      warnings: [],
    };
  });
  const [material] = await service.uploadMaterials(f.scope, [
    { name: "source.txt", bytes: Buffer.from("source") },
  ]);
  id = material!.id;
  await expect(service.extractMaterial(f.scope, id)).rejects.toThrow("scope");
});
