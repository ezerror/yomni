import { copyDevelopmentPlugin } from "../../../tools/plugin-dev.mjs";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
it("preserves nested runtime assets while omitting root development sources", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-plugin-resources-"));
  const source = join(root, "source"),
    target = join(root, "target");
  try {
    for (const path of [
      "src/private.ts",
      "node_modules/dependency/file.js",
      "vendor/devkit/index.js",
      "runtime/vendor/engine.py",
      "runtime/python/Lib/test/data.txt",
      "dist/index.cjs",
    ]) {
      const file = join(source, path);
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(file, path);
    }
    await copyDevelopmentPlugin(source, target);
    expect(
      await readFile(join(target, "runtime/vendor/engine.py"), "utf8"),
    ).toBe("runtime/vendor/engine.py");
    expect(
      await readFile(join(target, "runtime/python/Lib/test/data.txt"), "utf8"),
    ).toBe("runtime/python/Lib/test/data.txt");
    expect(await readFile(join(target, "dist/index.cjs"), "utf8")).toBe(
      "dist/index.cjs",
    );
    await expect(access(join(target, "src"))).rejects.toThrow();
    await expect(access(join(target, "vendor"))).rejects.toThrow();
    await expect(access(join(target, "node_modules"))).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
