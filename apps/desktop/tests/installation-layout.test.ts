import { expect, it } from "vitest";
import {
  assertLinkLayout,
  scanInstallationLayout,
  removeFailedOptionalLinks,
} from "../src/main/plugins/packages/installation-layout";
import { mkdtemp, mkdir, symlink, rmdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

it("rejects link ancestors regardless of inventory order and Windows casing", () => {
  expect(() =>
    assertLinkLayout([
      { path: "Node_Modules/link/file.js", target: "packages/other" },
      { path: "node_modules/LINK", target: "packages/real" },
    ]),
  ).toThrow("cannot contain");
  expect(() =>
    assertLinkLayout([{ path: "receipt.JSON", target: "packages/other" }]),
  ).toThrow("reserved");
});

it("allows siblings with a shared name prefix without traversing links", () => {
  expect(() =>
    assertLinkLayout([
      { path: "node_modules/link", target: "packages/real" },
      { path: "node_modules/link-extra/file.js", target: "packages/other" },
      { path: "packages/real/file.js", target: "packages/other" },
    ]),
  ).not.toThrow();
});

it("packages the JavaScript fallback after an optional native dependency is removed by pnpm", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-optional-build-"));
  const native = join(root, "packages", "optional-native");
  const javascript = join(root, "packages", "javascript");
  await mkdir(native, { recursive: true });
  await mkdir(javascript);
  await mkdir(join(root, "node_modules"));
  await symlink(native, join(root, "node_modules", "native"), "junction");
  await symlink(
    javascript,
    join(root, "node_modules", "javascript"),
    "junction",
  );
  try {
    const prepared = await scanInstallationLayout(root);
    await rmdir(native);
    await removeFailedOptionalLinks(
      root,
      prepared.links,
      new Set(["packages/optional-native"]),
    );
    const ready = await scanInstallationLayout(root);
    expect(ready.links).toEqual([
      { path: "node_modules/javascript", target: "packages/javascript" },
    ]);
    await removeFailedOptionalLinks(
      root,
      ready.links,
      new Set(["packages/javascript"]),
    );
    expect((await scanInstallationLayout(root)).links).toEqual(ready.links);
  } finally {
    // These are this test's two links; unlink them before deleting its own temporary tree.
    const { unlink } = await import("node:fs/promises");
    for (const name of ["native", "javascript"])
      await unlink(join(root, "node_modules", name)).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    if (!root.startsWith(join(tmpdir(), "yomni-optional-build-")))
      throw new Error("Unexpected fixture root");
    await rm(root, { recursive: true, force: true });
  }
});
