import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const { activate } = createRequire(import.meta.url)("../dist/index.cjs");
import { pluginContext } from "./plugin-context.mjs";

test("file manager contributes file-reference guidance through prompt sections", async () => {
  const host = pluginContext();
  try {
    const contributions = await activate(host);
    const manifest = JSON.parse(
      readFileSync(new URL("../yomni-manifest.json", import.meta.url), "utf8"),
    );
    assert.equal(contributions.promptSections, undefined);
    const sections = manifest.promptSections;
    assert.equal(sections[0].mode, "static");
    assert.equal(sections[0].id, "yomni.file-manager.file-references");
    assert.match(sections[0].text, /D:\/project\/AGENTS.md:150/);
    assert.match(sections[0].text, /分支名、命令、变量/);
    assert.match(sections[0].text, /不要编造路径或行号/);
  } finally {
    await host.lifetime.dispose();
  }
});
