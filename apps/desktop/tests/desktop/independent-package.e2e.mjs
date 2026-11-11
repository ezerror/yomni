import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const executablePath = process.argv[2];
if (!executablePath) throw new Error("Pass the packaged Yomni executable");
const expected = process.argv.slice(3).sort();
const data = await mkdtemp(join(tmpdir(), "pal-independent-package-"));
const app = await electron.launch({
  executablePath: resolve(executablePath),
  args: [],
  cwd: data,
  env: {
    ...process.env,
    YOMNI_DATA_DIR: data,
    YOMNI_TEST_DATA: "",
    YOMNI_PLUGINS_DIR: "",
    YOMNI_CONFIG: "",
    ELECTRON_RENDERER_URL: "",
    NODE_PATH: "",
  },
});
try {
  expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.pal));
  const result = await page.evaluate(async () =>
    window.pal.plugins.list((await window.pal.projects.list()).activeId),
  );
  expect(result.plugins.map((plugin) => plugin.manifest.id).sort()).toEqual(
    expected,
  );
  await page.screenshot({ path: join(data, "packaged.png") });
  console.log(
    JSON.stringify({
      packaged: true,
      plugins: expected,
      cwd: data,
      executablePath,
    }),
  );
} finally {
  await app.close();
}
