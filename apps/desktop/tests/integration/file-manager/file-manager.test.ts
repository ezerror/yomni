import {
  mkdtemp,
  mkdir,
  readFile,
  stat,
  symlink,
  writeFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { panel } from "./command-panel-fixture";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "yomni-files-"));
  roots.push(root);
  return root;
}

it("saves Office bytes through the native transaction and keeps a restorable revision", async () => {
  const root = await directory();
  const path = "summary.docx";
  const original = Buffer.from("PK\x03\x04original", "binary");
  const replacement = Buffer.from("PK\x03\x04changed", "binary");
  await writeFile(join(root, path), original);
  const p = await panel(root);
  const { document } = await p.run("document", { path, action: "read" });
  const save = { path, action: "save", version: document.version, content: replacement.toString("base64") };
  const saved = (await p.run("document", save)).document;
  expect(await readFile(join(root, path))).toEqual(replacement);
  await expect(p.run("document", save)).rejects.toThrow();
  await p.run("document", {
    path, action: "restore", version: saved.version, revision: saved.history[0].id,
  });
  expect(await readFile(join(root, path))).toEqual(original);
});

it("lists folders first and saves text with conflict protection", async () => {
  const root = await directory();
  await writeFile(join(root, "z.txt"), "before");
  await mkdir(join(root, "folder"));
  const p = await panel(root);
  expect((await p.render()).data).toMatchObject({
    rootEntries: [{ name: "folder" }, { name: "z.txt" }],
  });
  const opened = await p.run("read", { path: "z.txt" });
  await p.run("save", {
    path: "z.txt",
    content: "after",
    version: opened.result.version,
  });
  expect(await readFile(join(root, "z.txt"), "utf8")).toBe("after");
  await expect(
    p.run("save", {
      path: "z.txt",
      content: "stale",
      version: opened.result.version,
    }),
  ).rejects.toThrow();
  expect(await readFile(join(root, "z.txt"), "utf8")).toBe("after");
});
it("rejects traversal, root deletion and symlink escapes", async () => {
  const root = await directory(),
    outside = await directory();
  await writeFile(join(outside, "secret.txt"), "secret");
  await symlink(outside, join(root, "escape"), "junction");
  const p = await panel(root);
  await expect(p.run("read", { path: "../secret.txt" })).rejects.toThrow();
  await expect(p.run("delete", { path: "" })).rejects.toThrow();
  await expect(p.run("read", { path: "escape/secret.txt" })).rejects.toThrow();
  expect(await stat(root)).toBeTruthy();
});
it("applies gitignore to listing and filename search", async () => {
  const root = await directory();
  await writeFile(join(root, ".gitignore"), "ignored.txt\nbuild/\n");
  await writeFile(join(root, "visible-result.ts"), "export {};");
  await writeFile(join(root, "ignored.txt"), "hidden");
  await mkdir(join(root, "build"));
  await writeFile(join(root, "build/hidden-result.ts"), "hidden");
  const p = await panel(root);
  expect((await p.render()).data).toMatchObject({
    rootEntries: [{ name: ".gitignore" }, { name: "visible-result.ts" }],
  });
  expect(
    (await p.run("search", { query: "result" })).result.entries.map(
      (e: any) => e.path,
    ),
  ).toEqual(["visible-result.ts"]);
});
it("rejects unreferenced external reads and keeps explicit external references read-only", async () => {
  const root = await directory(),
    outside = await directory();
  await writeFile(join(root, "inside.md"), "# Inside");
  const external = join(outside, "outside.md");
  await writeFile(external, "# Outside");
  const p = await panel(root);
  expect(
    (
      await p.render({
        ...p.request,
        resource: JSON.stringify({ path: "inside.md" }),
      })
    ).data,
  ).toMatchObject({ resourceFile: { path: "inside.md" } });
  const request = {
    ...p.request,
    resource: JSON.stringify({ path: external }),
  };
  await expect(p.run("read", { path: external })).rejects.toThrow();
  expect((await p.render(request)).data).toMatchObject({
    rootEntries: [],
    resourceFile: { external: true, content: "# Outside" },
  });
  await expect(
    p.run(
      "save",
      { path: external, content: "changed", version: "old" },
      request,
    ),
  ).rejects.toThrow();
  expect(await readFile(external, "utf8")).toBe("# Outside");
});
it("previews an image through an opaque host resource and rejects text overwrite", async () => {
  const root = await directory(),
    file = join(root, "picture.png");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(file, png);
  const p = await panel(root);
  const opened = await p.run("read", { path: "picture.png" });
  expect(opened.result.source).toMatch(/^http:\/\/127\.0\.0\.1:/);
  await expect(
    p.run("save", {
      path: "picture.png",
      content: "oops",
      version: opened.result.version,
    }),
  ).rejects.toThrow("仅支持预览");
  expect(await readFile(file)).toEqual(png);
});
