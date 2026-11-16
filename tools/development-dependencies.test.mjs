import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
  access,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { linkDevelopmentDependencies } from "../packages/plugin-build/src/development-dependencies.mjs";

test("development snapshots retain local overrides and hoisted dependencies", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-hoisted-"));
  try {
    const source = join(root, "plugins/example");
    const target = join(root, "snapshot/node_modules");
    for (const [path, content] of [
      [
        "plugins/example/package.json",
        JSON.stringify({ dependencies: { "@sample/shared": "*", flat: "*" } }),
      ],
      ["node_modules/@sample/shared/value", "root"],
      ["node_modules/flat/value", "hoisted"],
      ["plugins/example/node_modules/@sample/shared/value", "local"],
      ["packages/sdk/value", "live"],
    ]) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    await linkDevelopmentDependencies(source, root, target, {
      "@yomni/plugin-sdk": join(root, "packages/sdk"),
    });
    assert.equal(
      await readFile(join(target, "@sample/shared/value"), "utf8"),
      "local",
    );
    assert.equal(await readFile(join(target, "flat/value"), "utf8"), "hoisted");
    assert.equal(
      await readFile(join(target, "@yomni/plugin-sdk/value"), "utf8"),
      "live",
    );
    assert.equal(
      await readFile(join(root, "node_modules/@sample/shared/value"), "utf8"),
      "root",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("snapshots resolve declared dependency kinds and transitive imports without workspace cycles", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-dependency-cycle-"));
  try {
    const source = join(root, "plugins/example");
    const target = join(
      root,
      "apps/desktop/artifacts/session/plugins/example/node_modules",
    );
    for (const [path, content] of [
      [
        "plugins/example/package.json",
        JSON.stringify({
          dependencies: { direct: "*" },
          devDependencies: { build: "*" },
          peerDependencies: { peer: "*" },
          optionalDependencies: { optional: "*", absent: "*" },
        }),
      ],
      [
        "node_modules/direct/index.js",
        'module.exports = require("transitive");',
      ],
      ["node_modules/transitive/index.js", 'module.exports = "resolved";'],
      ["node_modules/build/index.js", 'module.exports = "build";'],
      ["node_modules/peer/index.js", 'module.exports = "peer";'],
      ["node_modules/optional/index.js", 'module.exports = "optional";'],
    ]) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    await mkdir(join(root, "apps/desktop"), { recursive: true });
    await mkdir(join(root, "node_modules/@example"), { recursive: true });
    await symlink(
      join(root, "apps/desktop"),
      join(root, "node_modules/@example/desktop"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await linkDevelopmentDependencies(source, root, target);
    const require = createRequire(join(dirname(target), "entry.cjs"));
    for (const [name, expected] of [
      ["direct", "resolved"],
      ["build", "build"],
      ["peer", "peer"],
      ["optional", "optional"],
    ])
      assert.equal(require(name), expected);
    await assert.rejects(access(join(target, "@example/desktop")), {
      code: "ENOENT",
    });
    await assert.rejects(access(join(target, "transitive")), {
      code: "ENOENT",
    });
    // Exercise the ignored-file scan that blocked worktree creation on Windows.
    execFileSync("git", ["init", "--quiet", root]);
    await writeFile(
      join(root, ".gitignore"),
      "**/node_modules/\n**/artifacts/\n",
    );
    assert.equal(
      execFileSync(
        "git",
        [
          "-C",
          root,
          "ls-files",
          "--others",
          "--ignored",
          "--exclude-standard",
          "--",
          ":(glob)**/AGENTS.override.md",
        ],
        { encoding: "utf8", timeout: 5000, windowsHide: true },
      ),
      "",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
