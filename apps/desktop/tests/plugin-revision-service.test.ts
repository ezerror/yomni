import { pluginPackageFiles } from "./fixtures/plugin-package";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { ToolRegistry } from "@anypal/agent-host";
import { PluginService } from "../src/main/plugins/plugin-service";
import { PluginRevisionStore } from "../src/main/plugins/plugin-revisions";
import { PluginRevisionService } from "../src/main/plugins/plugin-revision-service";
import { prepareRevisionPackage } from "../src/main/plugins/packages/revision-package";
import {
  revisionCompiler,
  revisionCompilerPath,
} from "../src/main/plugins/revision-compiler";

let root: string;
let plugins: PluginService;
let revisions: PluginRevisionService;
let registry: ToolRegistry;
const id = "test.candidate";
const manifest = {
  declarations: {},
  apiVersion: 1,
  id,
  name: "Candidate",
  version: "1.0.0",
  main: "dist/index.cjs",
  permissions: [],
  tools: [
    {
      id: "candidate_echo",
      title: "Echo",
      description: "Echo",
      inputSchema: { type: "object" },
      requiredPermissions: [],
    },
  ],
};
const sources: Record<string, string> = {
  ...pluginPackageFiles(manifest),
  "src/index.ts":
    'import { value } from "./value"; export const activate = () => ({tools: [{definition: {id:"candidate_echo",title:"Echo",description:"Echo",inputSchema:{type:"object"},requiredPermissions:[]},execute:async()=>value}]});',
  "src/value.ts": 'export const value = "candidate-v1";',
};
const compiler = revisionCompiler(
  revisionCompilerPath(false, "unused", resolve("out/main")),
);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pal-revision-api-"));
  registry = new ToolRegistry();
  plugins = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    registry,
  );
  await plugins.initialize();
  revisions = new PluginRevisionService(
    new PluginRevisionStore(join(root, "revisions")),
    compiler,
    plugins,
    {
      prepare: (directory, digest, signal) =>
        prepareRevisionPackage({
          directory,
          digest,
          signal: signal ?? new AbortController().signal,
          root: join(root, "installations"),
          registry: "https://registry.npmjs.org/",
        }),
    },
  );
});
afterEach(async () => {
  await plugins.close();
  const inside = relative(resolve(tmpdir()), resolve(root));
  if (isAbsolute(inside) || !inside.startsWith("pal-revision-api-"))
    throw new Error("Invalid cleanup path");
  await rm(root, { recursive: true, force: true });
});

describe("production revision API", () => {
  it("distinguishes a missing revision from an empty preview history", async () => {
    await expect(
      revisions.previews("11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const first = await revisions.prepare({ sources });
    await expect(revisions.previews(first.id)).resolves.toEqual([]);
  });
  it("restores the previous grant when a stopped revision switch fails", async () => {
    const first = await revisions.prepare({ sources });
    await revisions.install(first.id);
    await plugins.setEnabled(id, true);
    await plugins.setEnabled(id, false);
    const next = await revisions.prepare({
      sources: {
        ...sources,
        ...pluginPackageFiles({ ...manifest, version: "2.0.0" }),
      },
      parent: first.id,
    });
    vi.spyOn(plugins, "refresh").mockRejectedValueOnce(
      new Error("composition unavailable"),
    );
    await expect(revisions.replace(next.id)).rejects.toThrow(
      "composition unavailable",
    );
    expect(plugins.list("").plugins[0]).toMatchObject({
      revisionId: first.id,
      granted: true,
      manifest: { version: "1.0.0" },
    });
    const reopened = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      new ToolRegistry(),
    );
    try {
      await reopened.initialize();
      expect(reopened.list("").plugins[0]).toMatchObject({
        revisionId: first.id,
        granted: true,
        manifest: { version: "1.0.0" },
      });
    } finally {
      await reopened.close();
    }
  });
  // Several real installer processes and activation rollback can exceed the unit-test budget.
  it("switches stopped revisions and rolls back after activation failure without losing data or configuration", async () => {
    const config = {
      greeting: { type: "string", title: "Greeting", default: "hello" },
    };
    const initial = {
      ...sources,
      ...pluginPackageFiles({ ...manifest, config }),
    };
    const first = await revisions.prepare({ sources: initial });
    await revisions.install(first.id);
    await plugins.config.update({
      id,

      revision: (await plugins.config.fresh(id)).revision,
      overrides: { greeting: "custom" },
    });
    await plugins.setEnabled(id, true);
    await mkdir(join(root, "storage", id), { recursive: true });
    await writeFile(join(root, "storage", id, "data.txt"), "keep me");
    const next = await revisions.prepare({
      sources: {
        ...initial,
        ...pluginPackageFiles({
          ...manifest,
          config,
          version: "2.0.0",
        }),
        "src/index.ts":
          'export const activate = () => { throw new Error("candidate activation failure"); };',
      },
      parent: first.id,
    });
    await expect(revisions.replace(next.id)).rejects.toThrow("Disable");
    await plugins.setEnabled(id, false);
    await revisions.replace(next.id);
    expect(plugins.list("").plugins[0]?.revisionId).toBe(next.id);
    expect(plugins.list("").plugins[0]?.granted).toBe(false);
    expect(plugins.config.read(id).values.greeting).toBe("custom");
    await plugins.setEnabled(id, true);
    expect(plugins.list("").plugins[0]?.error).toContain(
      "candidate activation failure",
    );
    await revisions.replace(first.id);
    await plugins.setEnabled(id, true);
    expect(plugins.list("").plugins[0]?.effectiveEnabled).toBe(true);
    expect(plugins.list("").plugins[0]?.revisionId).toBe(first.id);
    expect(await readFile(join(root, "storage", id, "data.txt"), "utf8")).toBe(
      "keep me",
    );
    expect(plugins.config.read(id).values.greeting).toBe("custom");
  }, 20_000);

  it("rejects configuration migrations before changing the current revision", async () => {
    const first = await revisions.prepare({ sources });
    await revisions.install(first.id);
    const next = await revisions.prepare({
      sources: {
        ...sources,
        ...pluginPackageFiles({
          ...manifest,
          config: { count: { type: "number", title: "Count", default: 0 } },
        }),
      },
    });
    await expect(revisions.replace(next.id)).rejects.toThrow("migration");
    expect(plugins.list("").plugins[0]?.revisionId).toBe(first.id);
  });
  it("compiles, installs disabled, enables through the normal service and persists its byte pin", async () => {
    const record = await revisions.prepare({ sources });
    expect(record.status).toBe("validated");
    await revisions.install(record.id);
    expect(plugins.list("").plugins[0]?.effectiveEnabled).toBe(false);
    expect(registry.entries()).toHaveLength(0);
    await plugins.setEnabled(id, true);
    expect(plugins.list("").plugins[0]?.effectiveEnabled).toBe(true);
    expect(registry.entries()).toHaveLength(1);
    const prefs = JSON.parse(await readFile(join(root, "prefs.json"), "utf8"));
    expect(prefs.installed[0].revision).toEqual({
      id: record.id,
      digest: record.artifactDigest,
    });
    await plugins.close();
    plugins = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      new ToolRegistry(),
    );
    await plugins.initialize();
    expect(plugins.list("").plugins[0]?.effectiveEnabled).toBe(true);
  });

  it("rejects edited pinned bytes before enabling and rechecks after metadata-only restart", async () => {
    const record = await revisions.prepare({ sources });
    await revisions.install(record.id);
    const prefs = JSON.parse(await readFile(join(root, "prefs.json"), "utf8"));
    await writeFile(
      join(prefs.installed[0].directory, "dist/index.cjs"),
      'throw new Error("UNVERIFIED_CODE_RAN")',
    );
    await expect(plugins.setEnabled(id, true)).rejects.toThrow(
      "Installed revision content changed",
    );
    expect(plugins.list("").plugins[0]).toMatchObject({
      enabled: false,
      granted: false,
      state: "inactive",
    });
    expect(registry.entries()).toHaveLength(0);
    await plugins.close();
    plugins = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      new ToolRegistry(),
    );
    await plugins.initialize();
    expect(plugins.list("").plugins[0]).toMatchObject({
      enabled: false,
      granted: false,
      state: "inactive",
    });
    await expect(plugins.setEnabled(id, true)).rejects.toThrow(
      "Installed revision content changed",
    );
    expect(plugins.list("").plugins[0]?.granted).toBe(false);
  });

  it("does not replace an installed version when a new candidate is built or imported", async () => {
    const first = await revisions.prepare({ sources });
    await revisions.install(first.id);
    await plugins.setEnabled(id, true);
    const next = await revisions.prepare({
      sources: {
        ...sources,
        ...pluginPackageFiles({ ...manifest, version: "2.0.0" }),
      },
      parent: first.id,
    });
    await expect(revisions.install(next.id)).rejects.toThrow(
      "already installed",
    );
    expect(plugins.list("").plugins[0]?.manifest.version).toBe("1.0.0");
    expect(plugins.list("").plugins[0]?.effectiveEnabled).toBe(true);
    expect(await revisions.list(id)).toHaveLength(2);
  });

  it("records compiler failures and continues the queue without reading local files", async () => {
    const bad = revisions.prepare({
      sources: {
        ...sources,
        "src/index.ts":
          'import secret from "../outside"; export const activate = () => secret;',
      },
    });
    const good = revisions.prepare({ sources });
    expect((await bad).status).toBe("failed");
    expect((await good).status).toBe("validated");
    await expect(revisions.install((await bad).id)).rejects.toThrow(
      "not validated",
    );
  });

  it("never executes package scripts or plugin top-level code during compilation", async () => {
    const record = await revisions.prepare({
      sources: {
        ...sources,
        "src/index.ts":
          'throw new Error("NO_EXECUTION"); export const activate = () => ({});',
        "package.json": JSON.stringify({
          ...JSON.parse(sources["package.json"]!),
          scripts: { prepare: "exit 1" },
        }),
      },
    });
    expect(record.status).toBe("validated");
    await revisions.install(record.id);
    expect(plugins.list("").plugins[0]?.state).toBe("inactive");
  });

  it("rejects unresolved dependencies and missing activate exports", async () => {
    for (const code of [
      'import v from "uninstalled"; export const activate = () => v;',
      "export const unrelated = 1;",
    ]) {
      const record = await revisions.prepare({
        sources: { ...sources, "src/index.ts": code },
      });
      expect(record.status).toBe("failed");
    }
  });
});
