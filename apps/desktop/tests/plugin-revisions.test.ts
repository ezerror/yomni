import { pluginPackageFiles } from "./fixtures/plugin-package";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import {
  PluginRevisionStore,
  revisionDigest,
  type RevisionFiles,
} from "../src/main/plugins/plugin-revisions";

let root: string;
let store: PluginRevisionStore;
const manifest = {
  apiVersion: 1,
  id: "test.evolution",
  name: "Evolution",
  version: "1.0.0",
  main: "dist/index.cjs",
  permissions: [],
};
const source = (extra: Record<string, string> = {}): RevisionFiles => ({
  ...pluginPackageFiles(manifest),
  "src/index.ts": "export function activate() {}",
  "package-lock.json": '{"lockfileVersion":3}',
  ...extra,
});
const build = async (sources: RevisionFiles): Promise<RevisionFiles> => ({
  "package.json": sources["package.json"]!,
  "yomni-manifest.json": sources["yomni-manifest.json"]!,
  "dist/index.cjs":
    "throw new Error('must never execute during validation'); exports.activate = () => {};",
});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "yomni-revisions-"));
  store = new PluginRevisionStore(root);
});
afterEach(async () => {
  const inside = relative(resolve(tmpdir()), resolve(root));
  if (
    isAbsolute(inside) ||
    inside.startsWith("..") ||
    !inside.startsWith("yomni-revisions-")
  )
    throw new Error("Invalid fixture cleanup path");
  await rm(root, { recursive: true, force: true });
});

describe("plugin revision candidates", () => {
  it("distinguishes missing and unvalidated candidates", async () => {
    await expect(
      store.get("11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({ code: "NOT_FOUND", retryable: false });
    const failed = await store.prepare({ sources: source() }, async () => {
      throw new Error("compiler failed");
    });
    await expect(store.verifiedArtifact(failed.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      retryable: false,
    });
  });
  it("preserves BOMs, accepts a CJS hashbang and rejects non-UTF-8 source text", async () => {
    const record = await store.prepare(
      { sources: source({ "notes.txt": "\uFEFFnotes" }) },
      async (sources) => ({
        ...(await build(sources)),
        "dist/index.cjs": "#!/usr/bin/env node\nexports.activate = () => {};",
      }),
    );
    expect(record.status).toBe("validated");
    await store.verifiedArtifact(record.id);
    await expect(
      store.prepare({ sources: source({ bad: "\ud800" }) }, build),
    ).rejects.toThrow("UTF-8");
  });
  it("preserves sources and lockfiles, validates without execution, and reopens after restart", async () => {
    const record = await store.prepare({ sources: source() }, build);
    expect(record.status).toBe("validated");
    expect(record.checks.every((check) => check.passed)).toBe(true);
    expect(
      await readFile(join(root, record.id, "source/package-lock.json"), "utf8"),
    ).toBe('{"lockfileVersion":3}');
    const reopened = new PluginRevisionStore(root);
    expect(await reopened.get(record.id)).toEqual(record);
    expect(await reopened.verifiedArtifact(record.id)).toBe(
      join(root, record.id, "artifact"),
    );
  });

  it("keeps failed builds and syntax failures without changing the preceding candidate", async () => {
    const first = await store.prepare({ sources: source() }, build);
    const failed = await store.prepare(
      { sources: source(), parent: first.id },
      async () => {
        throw new Error("compiler failed");
      },
    );
    expect(failed.status).toBe("failed");
    expect((await store.get(failed.id)).checks[0]?.detail).toContain(
      "compiler failed",
    );
    await expect(store.verifiedArtifact(failed.id)).rejects.toThrow(
      "not validated",
    );
    const syntax = await store.prepare(
      { sources: source(), parent: first.id },
      async (sources) => ({
        ...(await build(sources)),
        "dist/index.cjs": "exports.activate = (",
      }),
    );
    expect(syntax.status).toBe("failed");
    expect(syntax.artifactDigest).toBeTruthy();
    expect(await store.get(first.id)).toEqual(first);
    await store.verifiedArtifact(first.id);
  });

  it("rejects changes to permissions and identity by the builder", async () => {
    const record = await store.prepare(
      { sources: source() },
      async (sources) => ({
        ...(await build(sources)),
        ...pluginPackageFiles({
          ...manifest,
          permissions: ["yomni.process.spawn"],
        }),
      }),
    );
    expect(record.status).toBe("failed");
    expect(record.checks.at(-1)?.detail).toContain("changed the manifest");
  });

  it.each([
    "../escape",
    "C:/escape",
    "a\\b",
    "a/CON.txt",
    "a./x",
    "/root",
    "a//b",
  ])("rejects unsafe source path %s", async (path) => {
    await expect(
      store.prepare({ sources: source({ [path]: "bad" }) }, build),
    ).rejects.toThrow("path");
  });

  it("rejects path collisions before building", async () => {
    await expect(
      store.prepare({ sources: source({ A: "x", a: "y" }) }, build),
    ).rejects.toThrow("colliding");
    await expect(
      store.prepare({ sources: source({ a: "x", "a/b": "y" }) }, build),
    ).rejects.toThrow("collision");
  });

  it("preserves revision text and file collections beyond the former caps", async () => {
    const extra = Object.fromEntries(
      Array.from({ length: 513 }, (_, index) => [`notes/${index}.txt`, "note"]),
    );
    expect(revisionDigest(source(extra))).toMatch(/^[a-f0-9]{64}$/);
    const huge = "x".repeat(8 * 1024 * 1024 + 1);
    const record = await store.prepare({ sources: source({ huge }) }, build);
    expect(record.status).toBe("validated");
    expect((await store.sources(record.id)).huge).toBe(huge);
  });

  it.each(["source/src/index.ts", "artifact/dist/index.cjs"])(
    "detects tampering in %s",
    async (path) => {
      const record = await store.prepare({ sources: source() }, build);
      await writeFile(join(root, record.id, path), "changed");
      await expect(store.verifiedArtifact(record.id)).rejects.toThrow(
        "content changed",
      );
    },
  );

  it("rejects symlinked artifact trees", async () => {
    const record = await store.prepare({ sources: source() }, build);
    await symlink(
      join(root, record.id, "source"),
      join(root, record.id, "artifact/linked"),
      "junction",
    );
    await expect(store.verifiedArtifact(record.id)).rejects.toThrow("links");
  });

  it("rejects unrelated parent identities and invalid revision IDs", async () => {
    const first = await store.prepare({ sources: source() }, build);
    await expect(
      store.prepare(
        {
          parent: first.id,
          sources: source({
            ...pluginPackageFiles({ ...manifest, id: "test.other" }),
          }),
        },
        build,
      ),
    ).rejects.toThrow("another plugin");
    await expect(store.get("../outside")).rejects.toThrow(
      "Invalid revision id",
    );
  });

  it("compiles an actual TypeScript candidate using the existing public compiler", async () => {
    const record = await store.prepare(
      {
        sources: source({
          ...pluginPackageFiles({
            ...manifest,
            main: "dist/index.cjs",
          }),
          "src/index.ts":
            'throw new Error("DO_NOT_EXECUTE"); export function activate() { return {}; }',
        }),
      },
      async (sources) => {
        const workspace = await mkdtemp(join(root, "build-"));
        for (const [path, content] of Object.entries(sources)) {
          await mkdir(dirname(join(workspace, path)), { recursive: true });
          await writeFile(join(workspace, path), content);
        }
        const result = await buildPlugin(workspace);
        return {
          "package.json": sources["package.json"]!,
          "yomni-manifest.json": sources["yomni-manifest.json"]!,
          "dist/index.cjs": await readFile(result.output!, "utf8"),
        };
      },
    );
    expect(record.status).toBe("validated");
    await store.verifiedArtifact(record.id);
    expect(await store.list(manifest.id)).toEqual([record]);
    expect(await store.list("test.absent")).toEqual([]);
  });

  it("retains prototype-like filenames and detects invalid UTF-8 artifact edits", async () => {
    const record = await store.prepare(
      { sources: source() },
      async (sources) => ({
        ...(await build(sources)),
        ["__proto__"]: "ordinary file",
      }),
    );
    await store.verifiedArtifact(record.id);
    await writeFile(
      join(root, record.id, "artifact/__proto__"),
      Buffer.from([0xff]),
    );
    await expect(store.verifiedArtifact(record.id)).rejects.toThrow();
  });
});
