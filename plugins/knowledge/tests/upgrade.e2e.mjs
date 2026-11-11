import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startDesktop } from "./desktop-harness.mjs";

// The legacy package is explicit; the candidate uses the locked built-in archive.
const archive = process.argv[2] || (process.env.YOMNI_KNOWLEDGE_LEGACY_ARCHIVE ?? process.env.PAL_KNOWLEDGE_LEGACY_ARCHIVE);
assert(
  archive,
  "Pass the released external 0.13.0 .pal.tgz as the first argument",
);
await access(resolve(archive));
const h = await startDesktop({ knowledgeArchive: resolve(archive) });
const installed = async () => {
  const snapshot = await h.page.evaluate(() =>
    window.pal.plugins.list("default"),
  );
  const plugins = snapshot.plugins.filter(
    (plugin) => plugin.manifest.id === "pal.knowledge",
  );
  assert.equal(
    plugins.length,
    1,
    "External and built-in versions share one catalog entry",
  );
  return plugins[0];
};
try {
  assert.equal((await installed()).origin, "installed");
  assert.equal((await installed()).manifest.version, "0.13.0");
  assert.equal((await installed()).bundledVersion, "0.14.0");
  await h.open();
  const library = (
    await h.act("createLibrary", { area: "project", name: "迁移前资料" })
  ).libraryId;
  await h.act("createFolder", { name: "保留目录" });
  const folder = (await h.state()).folders[0].id;
  await h.act("openFolder", folder);
  const content = "# 已有资料\n\n从外部插件迁移到内置插件：星河。";
  await h.act("import", { title: "已有资料.md", content });
  const doc = (await h.state()).documents.find(
    (item) => item.title === "已有资料.md",
  );
  assert(doc);
  const filesystem = join(
    h.data,
    "data/plugins/storage/pal.knowledge/filesystem",
  );
  const before = await readFile(join(filesystem, "libraries.json"));

  // Remove only the installed selection using the existing generic lifecycle.
  const result = await h.page.evaluate(() =>
    window.pal.plugins.remove("pal.knowledge"),
  );
  assert(result.ok, JSON.stringify(result));
  await h.setEnabled(true);
  assert.equal((await installed()).origin, "bundled");
  assert.equal((await installed()).manifest.version, "0.14.0");
  assert.deepEqual(await readFile(join(filesystem, "libraries.json")), before);
  for (let activation = 0; activation < 2; activation++) {
    if (activation) {
      await h.setEnabled(false);
      await h.setEnabled(true);
      await h.page.reload();
    }
    await h.open();
    await h.act("selectLibrary", library);
    await h.act("openFolder", folder);
    await h.act("select", doc.id);
    assert.equal((await h.state()).selected.content, content);
    await expect(
      h.page.locator("[data-host-plugin-panel] .knowledge-workbench"),
    ).toBeVisible();
  }
  await h.capture("external-to-bundled");
  console.log(
    "PASS: external 0.13.0 -> bundled 0.14.0, one entry, retained filesystem and host mount across reactivation",
  );
} finally {
  await h.close();
}
