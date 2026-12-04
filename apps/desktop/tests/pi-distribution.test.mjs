import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compactPiRuntime } from "../tools/distribution/pi-runtime.mjs";

test("the offline Pi SDK and provider subpaths retain their modules, declarations and notices", async () => {
  const plugin = await mkdtemp(join(tmpdir(), "yomni-pi-distribution-"));
  const modules = join(plugin, "node_modules");
  const ai = "@earendil-works/pi-ai",
    coding = "@earendil-works/pi-coding-agent";
  const packages = {
    [ai]: {
      type: "module",
      version: "1.5.2",
      exports: {
        ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
        "./providers/*": "./dist/providers/*.js",
      },
    },
    [coding]: { type: "module", version: "1.5.2", exports: "./dist/index.js" },
    "provider-internal": {
      type: "module",
      exports: { types: "./index.d.ts", import: "./index.js" },
    },
  };
  const source = {
    [`${ai}/dist/index.js`]: 'export {value} from "provider-internal";',
    [`${ai}/dist/index.d.ts`]: 'export {value} from "provider-internal";',
    [`${ai}/dist/providers/lazy.js`]:
      'export const get = () => import(new URL("../index.js",import.meta.url));',
    [`${coding}/dist/index.js`]: 'throw Error("unbundled");',
    [`${coding}/dist/bundle/index.js`]: "export const session = true;",
    "provider-internal/index.js": "export const value = 7;",
    "provider-internal/index.d.ts": "export declare const value: number;",
    "provider-internal/LICENSE": "third party attribution",
    "provider-internal/dev/unrelated.mjs": "throw Error();",
  };
  for (const [name, fields] of Object.entries(packages))
    source[`${name}/package.json`] = JSON.stringify({ name, ...fields });
  try {
    for (const [file, contents] of Object.entries(source)) {
      const path = join(modules, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents);
    }
    await compactPiRuntime(plugin);
    await compactPiRuntime(plugin);
    const probe = join(plugin, "probe.mjs");
    await writeFile(
      probe,
      `import {get} from "${ai}/providers/lazy";import {session} from "${coding}";console.log((await get()).value,session);`,
    );
    expect(
      execFileSync(process.execPath, [probe], { encoding: "utf8" }).trim(),
    ).toBe("7 true");
    await expect(
      access(join(modules, "provider-internal/dev/unrelated.mjs")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      await readFile(join(modules, "provider-internal/index.d.ts"), "utf8"),
    ).toBe(source["provider-internal/index.d.ts"]);
    expect(
      await readFile(join(modules, "provider-internal/LICENSE"), "utf8"),
    ).toBe("third party attribution");
  } finally {
    await rm(plugin, { recursive: true, force: true, maxRetries: 3 });
  }
});
