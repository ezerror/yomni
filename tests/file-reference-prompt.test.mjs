import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { activate } = createRequire(import.meta.url)("../dist/index.cjs");

test("file manager contributes file-reference guidance through prompt sections", async () => {
  const contributions = await activate({});
  const sections = await contributions.promptSections[0].provide({
    sessionId: "test", runId: "test", signal: new AbortController().signal,
  });
  assert.equal(sections[0].id, "file-references");
  assert.match(sections[0].text, /D:\/project\/AGENTS.md:150/);
  assert.match(sections[0].text, /分支名、命令、变量/);
  assert.match(sections[0].text, /不要编造路径或行号/);
});
