import { expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import { lightweightModule } from "../../../packages/plugin-host/src/lightweight";
import { readDirectoryMetadata as readWorkspaceDirectory } from "../src/main/plugins/files/directory-metadata";
import { writePluginPackage } from "./fixtures/plugin-package";
import { inspectPluginPackage } from "../src/main/plugins/packages/inspect-package";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

const declaration = {
  apiVersion: 1,
  id: "example.small",
  name: "Small",
  version: "1",
  permissions: ["yomni.fs.read"],
  lightweight: { frontend: "main" },
  frontends: { main: { root: "ui", entry: "index.html" } },
};
it("reads a named panel renderer from the frontend-only manifest", async () => {
  const id = "example.small.files";
  const manifest = parsePluginManifest({
    ...declaration,
    declarations: {
      consumes: {
        slots: [
          {
            id,
            target: { slot: "yomni.app-conversations.panels", version: 1 },
            content: { renderer: id },
          },
        ],
      },
    },
  });
  expect(manifest.extensions).not.toContain("yomni.ui.panel");
  const activated = await lightweightModule(manifest).activate({} as never);
  expect(activated?.renderers).toMatchObject([{ id, frontend: "main" }]);
  expect(activated?.ui).toBeUndefined();
});

it("registers a frontend-only panel without evaluating backend code", async () => {
  const manifest = parsePluginManifest(declaration);
  expect(manifest.main).toBe("");
  expect(manifest.extensions).toEqual(["yomni.ui.panel"]);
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
it("validates frontend-only npm packages and their required assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-frontend-package-"));
  try {
    await writePluginPackage(root, { ...declaration, version: "1.0.0" });
    await mkdir(join(root, "ui"));
    await writeFile(join(root, "ui/index.html"), "<main>Panel</main>");
    expect(
      (await inspectPluginPackage(root)).manifest.lightweight?.frontend,
    ).toBe("main");
    await rm(join(root, "ui/index.html"));
    await expect(inspectPluginPackage(root)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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
        id: "example.invalid.settings",
        slot: "yomni.settings.general.item",
      },
      new AbortController().signal,
    ),
  ).toThrow("Project scope requires a panel");
});
it("pages directory metadata, excludes git and rejects traversal and links", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-directory-"));
  const outside = await mkdtemp(join(tmpdir(), "yomni-outside-"));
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
