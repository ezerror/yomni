import { pluginPackageFiles } from "./fixtures/plugin-package";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { build } from "esbuild";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, relative, isAbsolute, join } from "node:path";
import { PluginRevisionStore } from "../apps/desktop/src/main/plugins/plugin-revisions";
import { RevisionPreviewRunner } from "../apps/desktop/src/main/plugins/revision-preview";
import { PluginRevisionService } from "../apps/desktop/src/main/plugins/plugin-revision-service";
import { revisionCompiler } from "../apps/desktop/src/main/plugins/revision-compiler";
import { prepareRevisionPackage } from "../apps/desktop/src/main/plugins/packages/revision-package";

let root: string;
let store: PluginRevisionStore;
let runner: RevisionPreviewRunner;
const prepare = (directory: string, digest: string, signal?: AbortSignal) =>
  prepareRevisionPackage({
    directory,
    digest,
    signal: signal ?? new AbortController().signal,
    root: join(root, "installations"),
    registry: "https://registry.npmjs.org/",
  });
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "modera-preview-"));
  store = new PluginRevisionStore(join(root, "revisions"));
  const worker = join(root, "worker.cjs");
  await build({
    entryPoints: [
      resolve("core/apps/desktop/src/main/plugins/revision-preview.worker.ts"),
    ],
    outfile: worker,
    bundle: true,
    platform: "node",
    format: "cjs",
    tsconfig: resolve("tsconfig.json"),
  });
  runner = new RevisionPreviewRunner(store, worker, prepare, 1000);
});
afterAll(async () => {
  await runner.close();
  const inside = relative(resolve(tmpdir()), resolve(root));
  if (isAbsolute(inside) || !inside.startsWith("modera-preview-"))
    throw new Error("Unsafe cleanup");
  await rm(root, { recursive: true, force: true });
});
async function candidate(code: string) {
  const record = await store.prepare(
    {
      sources: {
        ...pluginPackageFiles({
          declarations: {},
          apiVersion: 1,
          id: "test.preview",
          name: "Preview",
          version: "1.0.0",
          main: "dist/index.cjs",
          permissions: [],
        }),
        "src/index.ts": code,
      },
    },
    revisionCompiler(resolve("core/packages/plugin-build/dist/build.mjs")),
  );
  expect(record.status).toBe("validated");
  return record;
}
describe("trusted child-process preview", () => {
  it("uses separate storage and strips parent credentials and Node injection settings", async () => {
    process.env.MODERA_PREVIEW_TEST_SECRET = "fixture-only-not-a-secret";
    try {
      const record = await candidate(
        'import { writeFile } from "node:fs/promises"; export async function activate(host) { if (process.env.MODERA_PREVIEW_TEST_SECRET || process.env.NODE_OPTIONS) throw new Error("Inherited environment"); await writeFile(host.storagePath + "/value.txt", "isolated"); return {}; }',
      );
      const result = await runner.run(record.id, record.artifactDigest!);
      expect(result.status).toBe("passed");
      expect(
        await readFile(
          join(
            root,
            "revisions",
            record.id,
            "previews",
            result.id,
            "storage/value.txt",
          ),
          "utf8",
        ),
      ).toBe("isolated");
      expect(await store.previews(record.id)).toEqual([result]);
    } finally {
      delete process.env.MODERA_PREVIEW_TEST_SECRET;
    }
  });
  it.each([
    [
      'export function activate() { throw new Error("PREVIEW_FAILURE"); }',
      "PREVIEW_FAILURE",
    ],
    ["export function activate() { process.exit(7); }", "without success"],
    ["export function activate() { while (true) {} }", "timed out"],
    [
      'export function activate() { return {}; } export function deactivate() { throw new Error("CLEANUP_FAILED"); }',
      "CLEANUP_FAILED",
    ],
  ])(
    "preserves failed execution without crashing the host",
    async (code, detail) => {
      const record = await candidate(code);
      const result = await runner.run(record.id, record.artifactDigest!);
      expect(result.status).toBe("failed");
      expect(result.detail).toContain(detail);
      expect(
        (
          await new PluginRevisionStore(join(root, "revisions")).previews(
            record.id,
          )
        )[0],
      ).toEqual(result);
      expect((await store.get(record.id)).status).toBe("validated");
    },
  );
  it("does not execute when user declines confirmation", async () => {
    const record = await candidate(
      'export function activate() { throw new Error("SHOULD_NOT_RUN"); }',
    );
    const service = new PluginRevisionService(
      store,
      async (value) => value,
      {
        importDirectory: async () => {},
        replaceRevision: async () => {},
        setEnabled: async () => {},
        list: () => ({ plugins: [], errors: [], configurationDiagnostics: [] }),
      },
      { prepare },
      { runner, confirm: async () => false },
    );
    expect(await service.preview(record.id)).toBeNull();
    expect(await store.previews(record.id)).toEqual([]);
  });
  it("rejects stale confirmation and records the failed attempt", async () => {
    const record = await candidate(
      'export function activate() { throw new Error("SHOULD_NOT_RUN"); }',
    );
    const result = await runner.run(record.id, "wrong-digest");
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("changed after confirmation");
  });
  it("cancels a running preview and rejects concurrent execution", async () => {
    const record = await candidate(
      "export function activate() { while (true) {} }",
    );
    const controller = new AbortController();
    const pending = runner.run(
      record.id,
      record.artifactDigest!,
      controller.signal,
    );
    await expect(runner.run(record.id, record.artifactDigest!)).rejects.toThrow(
      "busy",
    );
    setTimeout(() => controller.abort(), 100);
    const result = await pending;
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("cancelled");
  });
});
