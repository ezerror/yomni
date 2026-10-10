import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "yaml";
import { expect, it } from "vitest";
import { writeBundledComposition } from "../tools/distribution/bundled-composition.mjs";
import { corePluginDirectories } from "../tools/distribution/core-selection.mjs";
it.each(["workspace", "filesystem"])(
  "matches the shipped configuration to the actual %s package without rewriting package identity",
  async (name) => {
    const root = await mkdtemp(join(tmpdir(), "filesystem-distribution-"));
    try {
      const plugin = join(root, "plugins", name);
      await mkdir(plugin, { recursive: true });
      const manifest = JSON.stringify({ id: `modera.${name}` });
      await writeFile(join(plugin, "plugin.json"), manifest);
      const source = join(root, "source.yml"),
        target = join(root, "shipped.yml");
      await writeFile(
        source,
        "version: 1\nprofiles:\n  default:\n    plugins:\n      modera.filesystem: { enabled: true }\n",
      );
      await writeBundledComposition(source, join(root, "plugins"), target);
      expect(
        await corePluginDirectories(target, join(root, "plugins")),
      ).toEqual([name]);
      expect(
        parse(await readFile(target, "utf8")).profiles.default.plugins,
      ).toEqual({ [`modera.${name}`]: { enabled: true } });
      expect(await readFile(join(plugin, "plugin.json"), "utf8")).toBe(
        manifest,
      );
      expect(await readFile(source, "utf8")).toContain("modera.filesystem");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
