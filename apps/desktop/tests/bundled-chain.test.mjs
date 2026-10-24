import { it, expect } from "vitest";
import { readFile, access } from "node:fs/promises";

it("exposes one bundled lock chain without retired entry points or download adapters", async () => {
  const root = new URL("../../..", import.meta.url);
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  for (const name of [
    "lock:bundled-plugins",
    "package:desktop:locked",
    "publish:plugin-packages",
  ])
    expect(pkg.scripts[name]).toBeUndefined();
  for (const path of [
    "apps/desktop/config/bundled-plugins.lock.json",
    "apps/desktop/tools/distribution/update-bundled-lock.mjs",
    "apps/desktop/tools/distribution/bundled-packages.mjs",
    "apps/desktop/tools/distribution/verify-locked-desktop.mjs",
    "tools/verify-bundled-packages.mjs",
    "tools/publish-prebuilt-plugins.mjs",
  ])
    await expect(access(new URL(path, root))).rejects.toThrow();
  for (const path of [
    "tools/dev-session.mjs",
    "tools/app-release.mjs",
    "apps/desktop/tools/host-command.mjs",
    "apps/desktop/tools/distribution/package-desktop.mjs",
    "apps/desktop/src/main/index.ts",
  ]) {
    const source = await readFile(new URL(path, root), "utf8");
    for (const token of [
      "prepareBundledPackages",
      "bundled-plugins.lock.json",
      "bundled-plugins.json",
      "PAL_BUNDLED_PLUGINS_LOCK",
      "PAL_BUNDLED_PACKAGES_DIR",
    ])
      expect(source, path).not.toContain(token);
  }
  const lock = JSON.parse(
    await readFile(
      new URL("apps/desktop/plugin-packages/lock.json", root),
      "utf8",
    ),
  );
  expect(lock.plugins.length).toBeGreaterThan(0);
  for (const item of lock.plugins)
    await access(
      new URL("apps/desktop/plugin-packages/" + item.package, root),
    );
});
