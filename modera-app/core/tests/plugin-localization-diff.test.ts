import { it, expect } from "vitest";
import { localizeMetadata } from "../packages/contracts/src/localization";
import { parsePluginManifest } from "../packages/plugin-host/src/manifest";
import { lineDiff } from "../apps/desktop/src/renderer/src/features/plugin-ui/lineDiff";
import { pluginManifest } from "./plugin-manifest";
const manifest = pluginManifest("filesystem");
it("static metadata survives manifest parsing, supports locale fallback and keeps schema/IDs stable", () => {
  const parsed = parsePluginManifest(manifest);
  expect(localizeMetadata(parsed, "zh-CN").name).toBe("文件系统");
  expect(localizeMetadata(parsed, "en-US").name).toBe("Filesystem");
  expect(localizeMetadata(parsed, "fr").name).toBe(parsed.name);
  const tool = parsed.tools![0]!;
  expect(localizeMetadata(tool, "en-GB").title).toBe("Read file or directory");
  expect(localizeMetadata(tool, "en").id).toBe(tool.id);
  expect(localizeMetadata(tool, "en").inputSchema).toBe(tool.inputSchema);
  expect(localizeMetadata(tool, "zh-CN").description).toContain("按行读取");
  for (const definition of parsed.tools!) {
    expect(localizeMetadata(definition, "zh-CN").title).toBe(definition.title);
    expect(localizeMetadata(definition, "en-US").title).toBe(definition.locales?.en?.title);
  }
});
it("diff supports create/replace, line offsets, repeated lines and bounded large inputs", () => {
  expect(lineDiff("", "a\nb\nc\n")).toMatchObject({ added: 3, removed: 0 });
  const diff = lineDiff("one\ntwo\nthree\n", "one\nnew\nthree\n", 5);
  expect(diff).toMatchObject({ added: 1, removed: 1 });
  expect(diff.rows[1]).toMatchObject({
    left: { line: 6, text: "two", changed: true },
    right: { line: 6, text: "new", changed: true },
  });
  expect(lineDiff("a\na\n", "a\n")).toMatchObject({ added: 0, removed: 1 });
  expect(lineDiff("a\r\n", "a\n").newlineChanged).toBe(true);
  expect(lineDiff("a\n".repeat(10000), "b\n".repeat(10000))).toMatchObject({
    added: 200,
    removed: 200,
    truncated: true,
  });
});
