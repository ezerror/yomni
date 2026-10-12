import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const product = resolve(process.argv[2]);
const evidence = await mkdtemp(join(root, "artifacts/locked-desktop-"));
await mkdir(join(evidence, "profile"));
const lock = JSON.parse(
  await readFile(
    join(product, "resources/config/bundled-plugins.lock.json"),
    "utf8",
  ),
);
const env = {
  ...process.env,
  MODERA_DATA_DIR: join(evidence, "profile"),
  NODE_PATH: "",
  ELECTRON_RENDERER_URL: "",
};
for (const name of [
  "ELECTRON_RUN_AS_NODE",
  "MODERA_PLUGINS_DIR",
  "MODERA_DEFAULT_CONFIG",
  "MODERA_CONFIG",
  "MODERA_TRUSTED_CORE_PLUGINS_DIR",
])
  delete env[name];
let app;
let logs = "";
const result = { product, passed: false };
try {
  app = await electron.launch({
    executablePath: join(product, "Modera.exe"),
    cwd: evidence,
    env,
  });
  app.process().stdout?.on("data", (chunk) => {
    logs += chunk;
  });
  app.process().stderr?.on("data", (chunk) => {
    logs += chunk;
  });
  const page = await app.firstWindow();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable({ timeout: 30000 });
  const snapshot = await page.evaluate(async () =>
    window.modera.plugins.list((await window.modera.projects.list()).activeId),
  );
  expect(
    snapshot.plugins.filter((item) => item.manifest.kind !== "skill"),
  ).toHaveLength(lock.plugins.length);
  for (const item of lock.plugins) {
    const installed = snapshot.plugins.find(
      (plugin) => plugin.manifest.id === item.id,
    );
    expect(installed?.manifest.version, item.id).toBe(item.version);
    expect(installed?.state, item.id).not.toBe("error");
  }
  await page.screenshot({ path: join(evidence, "desktop.png") });
  result.plugins = snapshot.plugins.map((item) => ({
    id: item.manifest.id,
    version: item.manifest.version,
    state: item.state,
  }));
  result.passed = true;
} catch (error) {
  result.error = String(error.stack || error);
  process.exitCode = 1;
} finally {
  await app?.close();
  await writeFile(join(evidence, "process.log"), logs);
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(
    `Locked desktop ${result.passed ? "passed" : "failed"}: ${evidence}`,
  );
}
