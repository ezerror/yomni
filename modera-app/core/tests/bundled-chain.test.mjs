import { it, expect } from "vitest";
import { readFile, access } from "node:fs/promises";

it("exposes one bundled lock chain without retired entry points or download adapters", async () => {
  const root = new URL("../../../", import.meta.url);
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  for (const name of [
    "lock:bundled-plugins",
    "package:desktop:locked",
    "publish:plugin-packages",
  ])
    expect(pkg.scripts[name]).toBeUndefined();
  for (const path of [
    "modera-app/core/config/bundled-plugins.lock.json",
    "modera-app/core/tools/distribution/update-bundled-lock.mjs",
    "modera-app/core/tools/distribution/bundled-packages.mjs",
    "modera-app/core/tools/distribution/verify-locked-desktop.mjs",
    "tools/verify-bundled-packages.mjs",
    "tools/publish-prebuilt-plugins.mjs",
  ])
    await expect(access(new URL(path, root))).rejects.toThrow();
  for (const path of [
    "tools/dev-session.mjs",
    "tools/app-release.mjs",
    "modera-app/core/tools/host-command.mjs",
    "modera-app/core/tools/distribution/package-desktop.mjs",
    "modera-app/core/apps/desktop/src/main/index.ts",
  ]) {
    const source = await readFile(new URL(path, root), "utf8");
    for (const token of [
      "prepareBundledPackages",
      "bundled-plugins.lock.json",
      "bundled-plugins.json",
      "MODERA_BUNDLED_PLUGINS_LOCK",
      "MODERA_BUNDLED_PACKAGES_DIR",
    ])
      expect(source, path).not.toContain(token);
  }
  const lock = JSON.parse(
    await readFile(
      new URL("modera-app/core/plugin-packages/lock.json", root),
      "utf8",
    ),
  );
  expect(lock.plugins.length).toBeGreaterThan(0);
  for (const item of lock.plugins)
    await access(
      new URL("modera-app/core/plugin-packages/" + item.package, root),
    );
});
