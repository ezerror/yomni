import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  copyFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "yaml";
import { expect, it } from "vitest";
import { corePluginDirectories } from "../tools/distribution/core-selection.mjs";
it.each(["filesystem", "file-manager"])(
  "selects the exact current %s package identity",
  async (name) => {
    const root = await mkdtemp(join(tmpdir(), "filesystem-distribution-"));
    try {
      const plugin = join(root, "plugins", name);
      await mkdir(plugin, { recursive: true });
      const manifest = JSON.stringify({ yomni: { id: `yomni.${name}` } });
      await writeFile(join(plugin, "package.json"), manifest);
      const source = join(root, "source.yml"),
        target = join(root, "shipped.yml");
      await writeFile(
        source,
        `version: 1\nprofiles:\n  default:\n    plugins:\n      yomni.${name}: { enabled: true }\n`,
      );
      await copyFile(source, target);
      expect(
        await corePluginDirectories(target, join(root, "plugins")),
      ).toEqual([name]);
      expect(
        parse(await readFile(target, "utf8")).profiles.default.plugins,
      ).toEqual({ [`yomni.${name}`]: { enabled: true } });
      expect(await readFile(join(plugin, "package.json"), "utf8")).toBe(
        manifest,
      );
      expect(await readFile(source, "utf8")).toContain(`yomni.${name}`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
