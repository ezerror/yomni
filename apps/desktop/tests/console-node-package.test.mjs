import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { expect, it } from "vitest";
import {
  installerFixture,
  productFixture,
} from "./fixtures/bundled-product.mjs";
import { verifyBundledProduct } from "../tools/distribution/bundled-product.mjs";
import { inspectInstaller } from "../tools/distribution/installer-inventory.mjs";

function checksum(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

it.runIf(process.platform === "win32")(
  "checks the console runtime and license inside portable and installer products",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-console-node-"));
    try {
      const fixture = await productFixture(root);
      await expect(
        verifyBundledProduct(fixture.product),
      ).resolves.toBeDefined();

      const resources = join(fixture.product, "resources");
      const runtimePath = join(resources, "host-runtime.json");
      const runtime = JSON.parse(await readFile(runtimePath, "utf8"));
      const executable = Buffer.from("synthetic console runtime");
      const license = Buffer.from("synthetic distribution license");
      runtime.consoleNode = {
        version: "22.23.5",
        executableSha256: checksum(executable),
        licenseSha256: checksum(license),
      };
      const directory = join(resources, "console-node");
      await mkdir(directory);
      await writeFile(runtimePath, JSON.stringify(runtime));
      await writeFile(join(directory, "node.exe"), executable);
      await writeFile(join(directory, "LICENSE"), license);
      await expect(
        verifyBundledProduct(fixture.product),
      ).resolves.toBeDefined();
      await expect(
        inspectInstaller(await readFile(await installerFixture(fixture))),
      ).resolves.toBeDefined();

      await writeFile(join(directory, "node.exe"), "substituted executable");
      await expect(verifyBundledProduct(fixture.product)).rejects.toThrow(
        "Console Node.js asset checksum mismatch",
      );
      await expect(
        inspectInstaller(await readFile(await installerFixture(fixture))),
      ).rejects.toThrow("Console Node.js asset checksum mismatch");
    } finally {
      const inside = relative(tmpdir(), root);
      if (!inside || inside.startsWith("..") || isAbsolute(inside))
        throw new Error("Unsafe console-runtime test directory");
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
