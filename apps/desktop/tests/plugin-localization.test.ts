import { it, expect } from "vitest";
import { localizeMetadata } from "@anypal/contracts";
import { parsePluginManifest } from "@anypal/plugin-host";
import { readPluginManifest } from "./fixtures/plugin-package";
import { fileURLToPath } from "node:url";
const manifest = readPluginManifest(
  fileURLToPath(new URL("../../../plugins/filesystem", import.meta.url)),
);
it("static metadata survives manifest parsing, supports locale fallback and keeps schema/IDs stable", () => {
  const parsed = parsePluginManifest(manifest);
  expect(localizeMetadata(parsed, "zh-CN").name).toBe("文件系统");
  expect(localizeMetadata(parsed, "en-US").name).toBe("Filesystem");
  expect(localizeMetadata(parsed, "fr").name).toBe(parsed.name);
  const tool = parsed.tools![0]!;
  expect(localizeMetadata(tool, "en-GB").title).toBe("Read file or directory");
  expect(localizeMetadata(tool, "en").id).toBe(tool.id);
  expect(localizeMetadata(tool, "en").inputSchema).toBe(tool.inputSchema);
  expect(localizeMetadata(tool, "zh-CN").description).toMatch(
    /行.*读取|读取.*行/,
  );
  for (const definition of parsed.tools!) {
    expect(localizeMetadata(definition, "zh-CN").title).toBe(definition.title);
    expect(localizeMetadata(definition, "en-US").title).toBe(
      definition.locales?.en?.title,
    );
  }
});
