import { expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePluginManifest } from "../packages/plugin-host/src/manifest";
import { lightweightModule } from "../packages/plugin-host/src/lightweight";
import { readDirectoryMetadata as readWorkspaceDirectory } from "../apps/desktop/src/main/plugins/files/directory-metadata";
import { gzipSync } from "node:zlib";
import { decodePackage } from "../apps/desktop/src/main/plugins/plugin-package";
import { UiRegistry } from "../packages/plugin-host/src/ui-registry";

const declaration = {
  apiVersion: 1,
  id: "example.small",
  name: "Small",
  version: "1",
  permissions: ["pal.fs.read"],
  lightweight: { frontend: "main" },
  frontends: { main: { root: "ui", entry: "index.html" } },
};
it("registers a frontend-only panel without evaluating backend code", async () => {
  const manifest = parsePluginManifest(declaration);
  expect(manifest.main).toBe("");
  expect(manifest.extensions).toEqual(["pal.ui.panel"]);
  const contribution = await lightweightModule(manifest).activate({} as never);
  expect(contribution?.ui?.[0]?.frontend).toBe("main");
  expect(contribution?.ui?.[0]?.scope).toBe("project");
  for (const extra of [
    { main: "index.cjs" },
    { contributions: ["commands"] },
    { lightweight: { frontend: "missing" } },
    { hostInjection: { frontend: "main" } },
  ])
    expect(() => parsePluginManifest({ ...declaration, ...extra })).toThrow();
  expect(() =>
    parsePluginManifest({ ...declaration, lightweight: undefined }),
  ).toThrow();
});
it("validates frontend-only installed packages and their required assets", () => {
  const files = {
    "plugin.json": Buffer.from(JSON.stringify(declaration)).toString("base64"),
    "ui/index.html": Buffer.from("<main>Panel</main>").toString("base64"),
  };
  const pack = (value: Record<string, string>) =>
    gzipSync(
      JSON.stringify({
        format: 1,
        compatibility: {
          minHostVersion: "0.1.0",
          maxHostVersion: "999999.0.0",
          platforms: ["any"],
        },
        files: value,
      }),
    );
  expect(decodePackage(pack(files)).manifest.lightweight?.frontend).toBe(
    "main",
  );
  expect(() =>
    decodePackage(pack({ "plugin.json": files["plugin.json"] })),
  ).toThrow("Missing frontend entry");
});
it("preserves project binding in panel descriptors and rejects it on other slots", async () => {
  const contribution = (await lightweightModule(
    parsePluginManifest(declaration),
  ).activate({} as never))!.ui![0]!;
  const registry = new UiRegistry(() => true);
  registry.register(
    "example.small",
    contribution,
    new AbortController().signal,
  );
  expect(registry.list("project")[0]?.scope).toBe("project");
  const { scope: _scope, ...ordinary } = contribution;
  registry.register(
    "example.default",
    { ...ordinary, id: "example.default.panel" },
    new AbortController().signal,
  );
  registry.register(
    "example.pinned",
    { ...ordinary, id: "example.pinned.panel", scope: "conversation" },
    new AbortController().signal,
  );
  expect(
    registry.list("project").find((item) => item.id === "example.default.panel")
      ?.scope,
  ).toBe("conversation");
  expect(
    registry.list("project").find((item) => item.id === "example.pinned.panel")
      ?.scope,
  ).toBe("conversation");
  expect(() =>
    registry.register(
      "example.invalid",
      {
        ...contribution,
        id: "example.invalid.header",
        slot: "pal.conversation.header",
      },
      new AbortController().signal,
    ),
  ).toThrow("Project scope requires a panel");
});
it("pages directory metadata, excludes git and rejects traversal and links", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-directory-"));
  const outside = await mkdtemp(join(tmpdir(), "modera-outside-"));
  try {
    await mkdir(join(root, ".git"));
    await mkdir(join(root, "nested"));
    await symlink(
      outside,
      join(root, "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await Promise.all(
      Array.from({ length: 205 }, (_, index) =>
        writeFile(join(root, `file-${index}`), index ? "data" : ""),
      ),
    );
    const first = await readWorkspaceDirectory(root);
    const second = await readWorkspaceDirectory(root, "", first.nextOffset);
    expect(first.entries.length).toBe(200);
    const all = [...first.entries, ...second.entries];
    expect(all).toHaveLength(207);
    expect(all.find((item) => item.name === "file-0")?.size).toBe(0);
    expect(all.some((item) => item.name === ".git")).toBe(false);
    expect(all.find((item) => item.name === "linked")?.kind).toBe("link");
    for (const path of [
      ".git.",
      ".git ",
      "../",
      ".git",
      "C:/secret",
      "linked",
      "nested/../",
      "a\\b",
    ])
      await expect(readWorkspaceDirectory(root, path)).rejects.toThrow();
    await expect(
      readWorkspaceDirectory(root, "", 0, () => {
        throw new Error("revoked");
      }),
    ).rejects.toThrow("revoked");
    let calls = 0;
    await expect(
      readWorkspaceDirectory(root, "", 0, () => {
        if (++calls > 5) throw new Error("revoked during read");
      }),
    ).rejects.toThrow("revoked during read");
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
