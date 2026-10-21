import { writePluginPackage } from "./fixtures/plugin-package";
import { expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { corePluginDirectories } from "../tools/distribution/core-selection.mjs";

it("ships exactly the plugins named in the default composition", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-core-selection-"));
  try {
    const plugins = join(root, "plugins");
    await mkdir(plugins);
    for (const [directory, id] of [
      ["agent", "modera.agent"],
      ["market", "modera.market"],
    ] as const) {
      await mkdir(join(plugins, directory));
      await writePluginPackage(join(plugins, directory), { id });
    }
    const config = join(root, "default.yml");
    await writeFile(
      config,
      "version: 1\nprofiles:\n  default:\n    plugins:\n      modera.agent: { enabled: true }\n",
    );
    expect(await corePluginDirectories(config, plugins)).toEqual(["agent"]);
    await writeFile(
      config,
      "version: 1\nprofiles:\n  default:\n    plugins:\n      modera.agent: { enabled: true }\n      pal.find-skills: { enabled: true }\n",
    );
    expect(
      await corePluginDirectories(config, plugins, ["pal.find-skills"]),
    ).toEqual(["agent"]);
    await writeFile(
      config,
      "version: 1\nprofiles:\n  default:\n    plugins:\n      modera.missing: { enabled: false }\n",
    );
    await expect(corePluginDirectories(config, plugins)).rejects.toThrow(
      "Default plugin is missing",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
