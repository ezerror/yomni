import { writePluginPackage } from "./test-plugin-package.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  parseDevUserDirectory,
  prepareDevUserDirectory,
} from "./dev-user-directory.mjs";

async function copyDevelopmentProfile(workspace) {
  const path = "apps/desktop/src/main/infrastructure/development-profile.mjs";
  const target = join(workspace, path);
  await mkdir(dirname(target), { recursive: true });
  await cp(new URL(`../${path}`, import.meta.url), target);
}

test("user directory flags are consumed without losing other host arguments", () => {
  const cwd = resolve("caller");
  assert.deepEqual(
    parseDevUserDirectory(
      ["--user-dir", "data with spaces", "--config", "config.yml"],
      cwd,
    ),
    {
      userDir: join(cwd, "data with spaces"),
      args: ["--config", "config.yml"],
    },
  );
  for (const value of ["new"])
    assert.deepEqual(
      parseDevUserDirectory([`--user-dir=${value}`, "--forward"], cwd),
      {
        userDir: value,
        args: ["--forward"],
      },
    );
  assert.equal(
    parseDevUserDirectory(["--user-dir", "./new"], cwd).userDir,
    join(cwd, "new"),
  );
  assert.deepEqual(parseDevUserDirectory(["--forward"]), {
    userDir: undefined,
    args: ["--forward"],
  });
  for (const args of [
    ["--user-dir"],
    ["--user-dir="],
    ["--user-dir", " "],
    ["--user-dir", "--plugin", "all"],
  ])
    assert.throws(() => parseDevUserDirectory(args), /requires new/);
  assert.throws(
    () => parseDevUserDirectory(["--user-dir", "default"]),
    /was removed/,
  );
  assert.throws(() => parseDevUserDirectory([], cwd, "default"), /was removed/);
  assert.equal(
    parseDevUserDirectory(["--user-dir", "./default"], cwd).userDir,
    join(cwd, "default"),
  );
  assert.throws(
    () => parseDevUserDirectory(["--user-dir=new", "--user-dir", "default"]),
    /only be specified once/,
  );
});

test("fixed directories preserve data, new directories stay unique, and default uses the development home", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-user-dir-"));
  try {
    const options = {
      fallback: join(root, "session", "data"),
      freshRoot: join(root, "fresh"),
      home: root,
    };
    assert.equal(prepareDevUserDirectory(undefined, options), options.fallback);
    const fixed = join(root, "custom", "data");
    assert.equal(prepareDevUserDirectory(fixed, options), fixed);
    await writeFile(join(fixed, "conversation.json"), "existing conversation");
    prepareDevUserDirectory(fixed, options);
    assert.equal(
      await readFile(join(fixed, "conversation.json"), "utf8"),
      "existing conversation",
    );
    const first = prepareDevUserDirectory("new", options);
    const second = prepareDevUserDirectory("new", options);
    assert.notEqual(first, second);
    assert.ok(existsSync(first) && existsSync(second));
    assert.equal(
      prepareDevUserDirectory(undefined, { home: root }),
      join(root, ".yomni-dev"),
    );
    const file = join(root, "file");
    await writeFile(file, "not a directory");
    assert.throws(() => prepareDevUserDirectory(file, options));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("npm-consumed user directory flags do not leak a positional root to Electron", () => {
  const cwd = resolve("caller");
  assert.deepEqual(parseDevUserDirectory(["new", "--forward"], cwd, "true"), {
    userDir: "new",
    args: ["--forward"],
  });
  assert.deepEqual(
    parseDevUserDirectory(["custom data", "--forward"], cwd, "true"),
    {
      userDir: join(cwd, "custom data"),
      args: ["--forward"],
    },
  );
  for (const userDir of ["new"])
    assert.deepEqual(parseDevUserDirectory(["--forward"], cwd, userDir), {
      userDir,
      args: ["--forward"],
    });
  assert.deepEqual(
    parseDevUserDirectory(["--user-dir", "new"], cwd, "default"),
    {
      userDir: "new",
      args: [],
    },
  );
  assert.throws(() => parseDevUserDirectory([], cwd, "true"), /requires new/);
  assert.throws(
    () => parseDevUserDirectory(["--forward"], cwd, "true"),
    /requires new/,
  );
});

test("workspace dev sets the child data directory and does not forward user flags to Electron", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-user-cli-"));
  try {
    await mkdir(join(root, "tools"));
    await mkdir(join(root, "apps/desktop"), { recursive: true });
    for (const name of ["workspace.mjs", "dev-user-directory.mjs"])
      await cp(new URL(name, import.meta.url), join(root, "tools", name));
    await copyDevelopmentProfile(root);
    await writeFile(
      join(root, "tools/ensure-dev-assets.mjs"),
      "export async function ensureDevAssets() {}\n",
    );
    const npm = join(root, "npm.mjs");
    await writeFile(
      npm,
      "console.log(JSON.stringify({ shared: process.env.YOMNI_DEV_PRODUCTION_DATA, dataDir: process.env.YOMNI_DATA_DIR, args: process.argv.slice(2) }));",
    );
    const run = (args, extraEnv = {}, command = "dev") =>
      spawnSync(
        process.execPath,
        [
          join(root, "tools/workspace.mjs"),
          command,
          ...args,
          "--plugins-dir",
          root,
        ],
        {
          cwd: root,
          encoding: "utf8",
          windowsHide: true,
          env: {
            ...process.env,
            npm_execpath: npm,
            npm_config_plugin: "",
            npm_config_user_dir: "",
            HOME: root,
            USERPROFILE: root,
            YOMNI_DATA_DIR: join(root, "environment-data"),
            YOMNI_DEV_PRODUCTION_DATA: "1",
            YOMNI_TEST_DATA: "",
            ...extraEnv,
          },
        },
      );
    const shared = run([], {}, "dev:production-data");
    assert.equal(shared.status, 0, shared.stderr);
    const child = JSON.parse(shared.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(child.shared, "1");
    assert.equal(child.dataDir, undefined);
    assert.notEqual(run(["--user-dir=new"], {}, "dev:production-data").status, 0);
    const results = [];
    for (const args of [
      [],
      [],
      ["--user-dir=custom data"],
      ["--user-dir", "new"],
      ["--user-dir", "new"],
    ]) {
      const result = run(
        args,
        results.length === 1 ? { YOMNI_DATA_DIR: "" } : {},
      );
      assert.equal(result.status, 0, result.stderr);
      const output = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
      assert.equal(output.shared, undefined);
      assert.deepEqual(output.args, [
        "--ignore-scripts",
        "run",
        "dev",
        "--",
        "--plugins-dir",
        root,
      ]);
      results.push(output.dataDir);
    }
    assert.equal(results[0], join(root, "environment-data"));
    assert.equal(results[1], join(root, ".yomni-dev"));
    assert.equal(results[2], join(root, "custom data"));
    assert.notEqual(results[3], results[4]);
    assert.ok(existsSync(results[3]) && existsSync(results[4]));
    for (const [args, npmUserDir] of [
      [["custom data"], "true"],
      [[], "custom data"],
    ]) {
      const result = run(args, { npm_config_user_dir: npmUserDir });
      assert.equal(result.status, 0, result.stderr);
      const output = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
      assert.equal(output.dataDir, join(root, "custom data"));
      assert.deepEqual(output.args, [
        "--ignore-scripts",
        "run",
        "dev",
        "--",
        "--plugins-dir",
        root,
      ]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plugin development uses the selected data directory across explicit source restarts", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-plugin-user-cli-"));
  let child;
  try {
    const host = join(root, "yomni");
    const plugin = join(host, "plugins", "fixture-board");
    for (const path of [
      join(host, "tools"),
      join(host, "packages/contracts"),
      join(host, "packages/plugin-sdk"),
      join(host, "packages/plugin-host"),
      join(host, "packages/ui"),
      join(host, "apps/desktop/artifacts"),
      join(host, "node_modules", "yaml", "dist"),
      join(host, "node_modules", "electron"),
      join(host, "apps/desktop", "tools", "distribution"),
      join(host, "packages", "plugin-build", "src"),
      join(host, "packages", "plugin-build", "dist"),
      join(host, "apps/desktop", "config"),
      join(root, "bundled"),
      join(plugin, "node_modules"),
      join(plugin, "src"),
      join(plugin, "dist"),
    ])
      await mkdir(path, { recursive: true });
    await writeFile(join(host, "package-lock.json"), "{}");
    await writeFile(join(host, "apps/desktop/package.json"), "{}");
    await writeFile(
      join(host, "node_modules/electron/package.json"),
      '{"version":"test"}',
    );
    await writeFile(
      join(host, "apps/desktop/artifacts/dev-asset-state.json"),
      "{}",
    );
    for (const name of [
      "plugin-dev.mjs",
      "dev-user-directory.mjs",
      "plugin-build-cache.mjs",
      "shared-plugin-cache.mjs",
    ])
      await cp(new URL(name, import.meta.url), join(host, "tools", name));
    await copyDevelopmentProfile(host);
    for (const name of ["package-description.mjs", "package-parser.cjs"])
      await cp(
        new URL(`../packages/plugin-build/dist/${name}`, import.meta.url),
        join(host, "packages/plugin-build/dist", name),
      );
    await cp(
      new URL(
        "../packages/plugin-build/src/plugin-source-directory.mjs",
        import.meta.url,
      ),
      join(
        host,
        "packages",
        "plugin-build",
        "src",
        "plugin-source-directory.mjs",
      ),
    );
    await cp(
      new URL(
        "../packages/plugin-build/src/development-dependencies.mjs",
        import.meta.url,
      ),
      join(host, "packages/plugin-build/src/development-dependencies.mjs"),
    );
    await writeFile(
      join(host, "tools", "bundled-plugins.mjs"),
      `export async function prepareBundledPlugins() { return ${JSON.stringify(join(root, "bundled"))}; } export async function bundledSkillCatalog() { return []; }`,
    );
    await writeFile(
      join(host, "apps/desktop", "tools", "distribution", "core-selection.mjs"),
      "export async function corePluginDirectories() { return []; }",
    );
    await writeFile(
      join(host, "node_modules", "yaml", "package.json"),
      '{"type":"module","main":"dist/index.js"}',
    );
    await writeFile(
      join(host, "node_modules", "yaml", "dist", "index.js"),
      "export const parse = JSON.parse; export const stringify = JSON.stringify;",
    );
    await writeFile(
      join(host, "apps/desktop", "config", "default.yml"),
      JSON.stringify({ profiles: { default: { plugins: {} } } }),
    );
    await writePluginPackage(plugin, {
      id: "yomni.fixture-board",
      main: "dist/index.js",
    });
    await writeFile(join(plugin, "dist", "index.js"), "export default {};\n");
    const source = join(plugin, "src", "index.ts");
    await writeFile(source, "initial source");
    const captured = join(root, "launches.jsonl");
    const npm = join(root, "npm.mjs");
    await writeFile(
      npm,
      `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
      if (process.argv.includes("build") && process.cwd() === ${JSON.stringify(plugin)}) {
        mkdirSync("dist", { recursive: true });
        writeFileSync("dist/index.js", "export default {};\\n");
      }
      if (process.argv.includes("dev")) {
        appendFileSync(${JSON.stringify(captured)}, JSON.stringify({ dataDir: process.env.YOMNI_DATA_DIR, args: process.argv.slice(2) }) + "\\n");
        setInterval(() => {}, 1000);
      }`,
    );
    const launcher = join(host, "tools", "launch-test.mjs");
    await writeFile(
      launcher,
      `import { startPluginDev } from "./plugin-dev.mjs";
      process.on("message", () => process.emit("SIGINT"));
      await startPluginDev("fixture-board", ${JSON.stringify(host)}, { args: process.argv.slice(2) });
      process.disconnect();`,
    );
    let output = "";
    const launches = async (count) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const rows = existsSync(captured)
          ? (await readFile(captured, "utf8"))
              .trim()
              .split(/\r?\n/)
              .filter(Boolean)
              .map(JSON.parse)
          : [];
        if (rows.length >= count) return rows;
        if (child.exitCode !== null) assert.fail(output);
        await delay(50);
      }
      assert.fail(`Development launch timed out: ${output}`);
    };
    for (const { userDir, environmentDir } of [
      { userDir: undefined, environmentDir: undefined },
      { userDir: undefined, environmentDir: join(root, "environment-data") },
      {
        userDir: join(root, "fixed data"),
        environmentDir: join(root, "ignored-env"),
      },
      { userDir: "new", environmentDir: join(root, "ignored-env") },
    ]) {
      await writeFile(captured, "");
      const launch = (argumentsToForward) => {
        child = spawn(
          process.execPath,
          [launcher, ...argumentsToForward, "--forward"],
          {
            cwd: root,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe", "ipc"],
            env: {
              ...process.env,
              npm_execpath: npm,
              npm_config_user_dir: "",
              HOME: root,
              USERPROFILE: root,
              YOMNI_DATA_DIR: environmentDir ?? "",
            },
          },
        );
        child.stdout.on("data", (data) => {
          output += data;
        });
        child.stderr.on("data", (data) => {
          output += data;
        });
      };
      launch(userDir === undefined ? [] : ["--user-dir", userDir]);
      const [first] = await launches(1);
      const expected =
        userDir === undefined && !environmentDir
          ? join(root, ".yomni-dev")
          : (userDir ?? environmentDir);
      if (userDir === "new")
        assert.ok(
          first.dataDir.startsWith(
            join(host, "apps/desktop", "artifacts", "test-profiles"),
          ),
        );
      else assert.equal(first.dataDir, expected);
      assert.ok(!first.args.includes("--user-dir"));
      assert.ok(first.args.includes("--forward"));
      const firstStopped = new Promise((done) => child.once("exit", done));
      child.send("stop");
      await firstStopped;
      assert.equal(child.exitCode, 130, output);
      await writeFile(source, `changed source ${userDir}`);
      launch(["--user-dir", first.dataDir]);
      const [, second] = await launches(2);
      assert.equal(second.dataDir, first.dataDir);
      assert.ok(output.includes(`Yomni data: ${first.dataDir}`));
      const stopped = new Promise((done) => child.once("exit", done));
      child.send("stop");
      await stopped;
      assert.equal(child.exitCode, 130, output);
      child = undefined;
    }
  } finally {
    if (child && child.exitCode === null) {
      const stopped = new Promise((done) => child.once("exit", done));
      child.kill();
      await stopped;
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("development refuses the installed profile, its aliases and pending relocation destination", async () => {
  const home = await mkdtemp(join(tmpdir(), "yomni-dev-location-"));
  try {
    const selected = join(home, "selected");
    const pending = join(home, "pending");
    await mkdir(selected);
    const alias = join(home, "alias");
    await symlink(
      selected,
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    await writeFile(
      join(home, ".yomni-location.json"),
      JSON.stringify({ path: selected }),
    );
    await writeFile(
      join(home, ".yomni-relocation.json"),
      JSON.stringify({ source: selected, destination: pending }),
    );
    assert.equal(
      prepareDevUserDirectory(undefined, { home }),
      join(home, ".yomni-dev"),
    );
    for (const directory of [
      home,
      join(home, ".yomni"),
      selected,
      alias,
      join(alias, "child"),
      pending,
    ]) {
      assert.throws(
        () => prepareDevUserDirectory(directory, { home }),
        /overlaps/,
      );
    }
    assert.throws(
      () => prepareDevUserDirectory(undefined, { home, fallback: selected }),
      /overlaps/,
    );
    assert.throws(
      () =>
        prepareDevUserDirectory("new", {
          home,
          freshRoot: join(selected, "child"),
        }),
      /overlaps/,
    );
    const isolated = join(home, "isolated");
    assert.equal(prepareDevUserDirectory(isolated, { home }), isolated);
    assert.equal(existsSync(join(selected, "child")), false);
    assert.equal(existsSync(pending), false);
    assert.equal(
      JSON.parse(await readFile(join(home, ".yomni-location.json"), "utf8"))
        .path,
      selected,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("development starts independently of invalid installed profile metadata", async () => {
  const home = await mkdtemp(join(tmpdir(), "yomni-dev-location-"));
  try {
    const pointer = join(home, ".yomni-location.json");
    const relocation = join(home, ".yomni-relocation.json");
    await writeFile(pointer, "{");
    await writeFile(relocation, JSON.stringify({ destination: "relative" }));
    assert.equal(
      prepareDevUserDirectory(undefined, { home }),
      join(home, ".yomni-dev"),
    );
    assert.equal(await readFile(pointer, "utf8"), "{");
    assert.equal(
      JSON.parse(await readFile(relocation, "utf8")).destination,
      "relative",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
