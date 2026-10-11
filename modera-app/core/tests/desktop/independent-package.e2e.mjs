import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const executablePath = process.argv[2];
if (!executablePath) throw new Error("Pass the packaged Modera executable");
const expected = process.argv.slice(3).sort();
const data = await mkdtemp(join(tmpdir(), "modera-independent-package-"));
const app = await electron.launch({
  executablePath: resolve(executablePath),
  args: [],
  cwd: data,
  env: {
    ...process.env,
    MODERA_DATA_DIR: data,
    MODERA_TEST_DATA: "",
    MODERA_PLUGINS_DIR: "",
    MODERA_CONFIG: "",
    ELECTRON_RENDERER_URL: "",
    NODE_PATH: "",
  },
});
try {
  expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.modera));
  const result = await page.evaluate(async () =>
    window.modera.plugins.list((await window.modera.projects.list()).activeId),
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
