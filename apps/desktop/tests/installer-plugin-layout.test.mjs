import { createPackage } from "@electron/asar";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  installerFixture,
  productFixture,
} from "./fixtures/bundled-product.mjs";
import { inspectInstaller } from "../tools/distribution/installer-inventory.mjs";
import { physicalFiles } from "../tools/distribution/physical-files.mjs";

const { mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } =
  physicalFiles;

it.runIf(process.platform === "win32")(
  "verifies archived bundled plugins and rejects duplicate installer members or a loose copy",
  async () => {
    const root = await mkdtemp(
      join(tmpdir(), "yomni-installer-plugin-layout-"),
    );
    try {
      const fixture = await productFixture(root);
      const resources = join(fixture.product, "resources");
      const plugins = join(resources, "plugins");
      const directory = fixture.entry.directory;
      const archived = join(root, "archived");
      const loosePackage = join(plugins, directory);
      const archivePackage = join(archived, directory);
      const layout = join(plugins, "layout.json");
      const inspect = async (extraMembers) =>
        inspectInstaller(
          await readFile(await installerFixture(fixture, extraMembers)),
          fixture.lock,
        );

      await writeFile(
        layout,
        JSON.stringify({ format: 1, archived: [directory] }),
      );
      await expect(inspect()).rejects.toThrow("plugin archive layout");

      await mkdir(archived);
      await rename(loosePackage, archivePackage);
      await createPackage(archived, join(resources, "plugins.asar"));
      expect((await inspect()).lock).toEqual(fixture.lock);
      await expect(inspect(["resources/plugins.asar"])).rejects.toThrow(
        "missing or duplicated",
      );

      const unpacked = join(resources, "plugins.asar.unpacked");
      await mkdir(unpacked);
      await expect(inspect()).rejects.toThrow("Unexpected unpacked");
      await rmdir(unpacked);

      await rename(archivePackage, loosePackage);
      await expect(inspect()).rejects.toThrow("plugin package inventory");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
