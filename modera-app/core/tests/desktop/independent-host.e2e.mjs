import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = await mkdtemp(join(tmpdir(), "modera-independent-host-"));
const plugins = join(root, "arbitrary plugin collection");
const fixture = join(plugins, "fixture");
await mkdir(fixture, { recursive: true });
await writePluginPackage(join(fixture), {
  apiVersion: 1,
  id: "test.independent",
  name: "Independent fixture",
  version: "1.0.0",
  main: "index.cjs",
  permissions: [],
});
await writeFile(
  join(fixture, "index.cjs"),
  "exports.activate = async () => ({});\n",
);
for (const withPlugins of [false, true]) {
  const app = await electron.launch({
    args: [
      resolve("core/tests/desktop/bootstrap.mjs"),
      ...(withPlugins ? ["--plugins-dir", plugins] : []),
    ],
    env: {
      ...process.env,
      MODERA_TEST_DATA: join(root, withPlugins ? "with-plugins" : "host-only"),
      MODERA_PLUGINS_DIR: "",
      MODERA_CONFIG: "",
      ELECTRON_RENDERER_URL: "",
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.modera));
    const result = await page.evaluate(async () =>
      window.modera.plugins.list(
        (await window.modera.projects.list()).activeId,
      ),
    );
    expect(result.plugins.map((plugin) => plugin.manifest.id)).toEqual(
      withPlugins ? ["test.independent"] : [],
    );
    await page.screenshot({
      path: join(root, withPlugins ? "with-plugins.png" : "host-only.png"),
    });
    console.log(
      JSON.stringify({
        withPlugins,
        plugins: result.plugins.length,
        windowOpened: true,
      }),
    );
  } finally {
    await app.close();
  }
}
console.log("Evidence: " + root);
