import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  cp,
  lstat,
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  join,
  relative,
  resolve,
  isAbsolute,
} from "node:path";
import { fileURLToPath } from "node:url";

// Reproduce the already locked production dependency tree without fetching or executing scripts.
async function copyLockedDependencies(sourcePackage, destination) {
  const workspace = fileURLToPath(new URL("../../../", import.meta.url));
  const lock = JSON.parse(
    await readFile(join(workspace, "package-lock.json"), "utf8"),
  );
  const prepared = [];
  const copy = async (source, target) => {
    const pkg = JSON.parse(
        await readFile(join(source, "package.json"), "utf8"),
      ),
      require = createRequire(join(source, "package.json"));
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      if (name.startsWith("@yomni/"))
        throw new Error("Private runtime dependency in packed owner: " + name);
      const from = dirname(require.resolve(name + "/package.json")),
        record = JSON.parse(await readFile(join(from, "package.json"), "utf8")),
        key = relative(workspace, from).replaceAll("\\", "/");
      assert.equal(
        record.version,
        lock.packages[key]?.version,
        "Dependency must match the current exact lock",
      );
      const to = join(target, "node_modules", name);
      await cp(from, to, {
        recursive: true,
        filter: async (path) => {
          if (path !== from && basename(path) === "node_modules") return false;
          if ((await lstat(path)).isSymbolicLink())
            throw new Error("Unexpected dependency link");
          return true;
        },
      });
      prepared.push(name + "@" + record.version);
      await copy(from, to);
    }
  };
  const current = JSON.parse(
      await readFile(join(sourcePackage, "package.json"), "utf8"),
    ),
    packed = JSON.parse(
      await readFile(join(destination, "package.json"), "utf8"),
    );
  assert.deepEqual(packed.dependencies, current.dependencies);
  await copy(sourcePackage, destination);
  return prepared;
}

const [mode, input, nodeExecutable] = process.argv.slice(2);
if (mode === "--worker") {
  const root = resolve(input),
    require = createRequire(import.meta.url);
  const {
    PluginRuntime,
    parsePluginManifest,
    bindPluginModule,
    AgentToolsClient,
  } = require(join(root, "runtime.cjs"));
  const pkg = JSON.parse(
    await readFile(join(root, "package/package.json"), "utf8"),
  );
  const declaration = JSON.parse(
    await readFile(join(root, "package/yomni-manifest.json"), "utf8"),
  );
  const tag = process.versions.electron ? "electron" : "node",
    log = join(root, "mcp-" + tag + ".log");
  const enabled = new Set([
    pkg.yomni.id,
    "example.platform",
    "example.consumer",
    "yomni.agent-tools",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, "state", tag, id),
  );
  const managerPkg = JSON.parse(
    await readFile(join(root, "manager/package/package.json"), "utf8"),
  );
  const managerDeclaration = JSON.parse(
    await readFile(join(root, "manager/package/yomni-manifest.json"), "utf8"),
  );
  runtime.add({
    manifest: parsePluginManifest({
      id: managerPkg.yomni.id,
      name: managerPkg.name,
      version: managerPkg.version,
      apiVersion: 1,
      main: managerPkg.exports,
      ...managerDeclaration,
    }),
    load: async () =>
      require(join(root, "manager/package", managerPkg.exports)),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: pkg.yomni.id,
      name: pkg.name,
      version: pkg.version,
      apiVersion: 1,
      main: pkg.exports,
      ...declaration,
    }),
    load: async () => require(join(root, "package", pkg.exports)),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.platform",
      name: "Test OS codec",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: ["yomni.storage.read", "yomni.storage.write"],
      provides: {
        "example.platform.secrets": {
          contract: "yomni.platform.secure-storage",
          apiVersion: 1,
        },
      },
    }),
    load: async () =>
      bindPluginModule({
        activate: async () => ({
          services: {
            "example.platform.secrets": {
              contract: "yomni.platform.secure-storage",
              apiVersion: 1,
              methods: {
                status: {
                  requiredPermissions: ["yomni.storage.read"],
                  call: async () => ({ available: true }),
                },
                encrypt: {
                  requiredPermissions: ["yomni.storage.write"],
                  call: async ({ value }) => ({
                    ciphertext: Buffer.from(value).toString("base64"),
                  }),
                },
                decrypt: {
                  requiredPermissions: ["yomni.storage.read"],
                  call: async ({ ciphertext }) => ({
                    value: Buffer.from(ciphertext, "base64").toString(),
                  }),
                },
              },
            },
          },
        }),
      }),
  });
  let consumer;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.consumer",
      name: "Ordinary pack consumer",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: [
        "yomni.connectors.read",
        "yomni.connectors.write",
        "yomni.connectors.configurations.read",
        "yomni.process.spawn",
        "yomni.network.fetch",
        "yomni.agent-tools.read",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
      ],
      consumes: {
        toolCatalog: {
          contract: "yomni.agent-tools.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        toolExecution: {
          contract: "yomni.agent-tools.execution",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        toolManagement: {
          contract: "yomni.agent-tools.management",
          apiVersion: 1,
          autoBind: true,
        },
        catalog: {
          contract: "yomni.connectors.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        operations: {
          contract: "yomni.connectors.operations",
          apiVersion: 1,
          autoBind: true,
        },
        configurations: {
          contract: "yomni.connectors.mcp-configurations",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        tools: {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
      },
    }),
    load: async () =>
      bindPluginModule({
        activate: async (host) => {
          consumer = host;
          return {};
        },
      }),
  });
  try {
    await runtime.reconcile(enabled, {});
    assert.deepEqual(
      runtime.list().filter((row) => row.state === "error"),
      [],
    );
    const id = await consumer.services.operations.call("save", {
      name: "Packed MCP",
      transport: "stdio",
      command: nodeExecutable,
      args: [join(root, "mcp-server.cjs")],
      env: { MCP_LOG: log, TEST_SECRET: "pack-private-key" },
    });
    await consumer.services.operations.call(
      "setEnabled",
      { id, enabled: true, scope: { projectId: "project" } },
      { projectId: "project" },
    );
    const context = {
        projectId: "project",
        sessionId: "session",
        runId: "run",
      },
      scope = { projectId: "project", sessionId: "session" };
    const catalog = await consumer.services.tools.call(
      "catalog",
      { context },
      scope,
    );
    assert.equal(catalog.definitions.length, 1);
    const manager = new AgentToolsClient({
      catalog: consumer.services.toolCatalog,
      execution: consumer.services.toolExecution,
      management: consumer.services.toolManagement,
    });
    await manager.setApprovalMode("full");
    const execution = await manager.openExecutor({
      ...context,
      signal: new AbortController().signal,
    });
    try {
      const result = await execution.execute(
        {
          id: "packed-call",
          name: catalog.definitions[0].id,
          input: { value: "packed result" },
        },
        { ...context, signal: new AbortController().signal },
      );
      assert.match(result, /packed result/);
    } finally {
      await execution.close();
    }
    const snapshot = await consumer.services.configurations.call(
      "snapshot",
      { scope: { projectId: "project" } },
      scope,
    );
    assert.equal(
      snapshot.configurations[0].env.TEST_SECRET,
      "pack-private-key",
    );
    assert.equal(snapshot.signal.aborted, false);
    const pid = JSON.parse((await readFile(log, "utf8")).split("\n")[0]).pid;
    enabled.delete(pkg.yomni.id);
    await runtime.reconcile(enabled, {});
    assert.equal(snapshot.signal.aborted, true);
    assert.throws(() => process.kill(pid, 0));
    console.log(
      JSON.stringify({
        runtime: process.versions.electron ? "electron" : "node",
        activation: true,
        standardToolProtocol: true,
        actualStdioProcess: true,
        outsideRepository: root,
      }),
    );
  } finally {
    await runtime.close();
  }
} else {
  if (!mode || !input || input.startsWith("--"))
    throw new Error("Expected connector and Agent tools npm archive paths");
  const archive = await realpath(resolve(mode));
  const root = await mkdtemp(join(tmpdir(), "yomni-connectors-packed-"));
  try {
    execFileSync("tar", ["-xf", archive, "-C", root], { windowsHide: true });
    await mkdir(join(root, "manager"));
    execFileSync(
      "tar",
      ["-xf", await realpath(resolve(input)), "-C", join(root, "manager")],
      { windowsHide: true },
    );
    const preparedDependencies = await copyLockedDependencies(
      fileURLToPath(new URL("../../agent-tools/", import.meta.url)),
      join(root, "manager/package"),
    );
    await copyFile(fileURLToPath(import.meta.url), join(root, "probe.mjs"));
    await copyFile(
      fileURLToPath(new URL("./fixtures/mcp-server.cjs", import.meta.url)),
      join(root, "mcp-server.cjs"),
    );
    const { build } = await import("esbuild");
    const host = fileURLToPath(
      new URL("../../../packages/plugin-host/src/index.ts", import.meta.url),
    );
    const sdk = fileURLToPath(
      new URL(
        "../../../packages/plugin-sdk/src/yomni-binding.ts",
        import.meta.url,
      ),
    );
    // Only the standard test kernel is bundled here; the business module comes solely from its archive.
    await build({
      stdin: {
        contents: `export {PluginRuntime,parsePluginManifest} from ${JSON.stringify(host)};export {bindPluginModule} from ${JSON.stringify(sdk)}; export {AgentToolsClient} from ${JSON.stringify(fileURLToPath(new URL("../../../packages/plugin-sdk/src/agent-tools.ts", import.meta.url)))};`,
        resolveDir: fileURLToPath(new URL("../../../", import.meta.url)),
      },
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      outfile: join(root, "runtime.cjs"),
      logLevel: "silent",
    });
    execFileSync(
      process.execPath,
      [join(root, "probe.mjs"), "--worker", root, process.execPath],
      {
        cwd: root,
        stdio: "inherit",
        windowsHide: true,
        env: { ...process.env, NODE_PATH: "" },
      },
    );
    if (process.argv.includes("--electron")) {
      const require = createRequire(import.meta.url),
        electron = require("electron");
      execFileSync(
        electron,
        [join(root, "probe.mjs"), "--worker", root, process.execPath],
        {
          cwd: root,
          stdio: "inherit",
          windowsHide: true,
          env: { ...process.env, NODE_PATH: "", ELECTRON_RUN_AS_NODE: "1" },
        },
      );
    }
    console.log(
      JSON.stringify({
        archive,
        preparedDependencies,
        sha256: createHash("sha256")
          .update(await readFile(archive))
          .digest("hex"),
      }),
    );
  } finally {
    const rel = relative(tmpdir(), root);
    if (
      !rel.startsWith("..") &&
      !isAbsolute(rel) &&
      rel.startsWith("yomni-connectors-packed-")
    )
      await rm(root, { recursive: true, force: true });
  }
}
