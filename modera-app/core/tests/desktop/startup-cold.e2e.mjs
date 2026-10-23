import { _electron as electron, expect } from "@playwright/test";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  accountPage,
  setupAdministrator,
  workspacePage,
} from "./account-pages.mjs";

// Launch the built product against fresh user data, without test-provided plugin roots.
const data = await mkdtemp(join(tmpdir(), "pal-cold-start-"));
const artifacts = resolve("artifacts/desktop/startup-cold", String(Date.now()));
await mkdir(artifacts, { recursive: true });
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
  PAL_STARTUP_PROFILE: "1",
};
for (const key of [
  "MODERA_PLUGINS_DIR",
  "MODERA_TRUSTED_CORE_PLUGINS_DIR",
  "ELECTRON_RUN_AS_NODE",
])
  delete env[key];
const results = [];
const shipped = JSON.parse(
  await readFile("artifacts/product-plugins/lock.json", "utf8"),
);
let app;
try {
  expect(await readdir(data)).toEqual([]);
  for (const mode of ["cold", "warm"]) {
    let logs = "";
    const started = performance.now();
    app = await electron.launch({
      args: [resolve("core/tests/desktop/bootstrap.mjs")],
      env,
    });
    app.process().stdout.on("data", (chunk) => {
      logs += chunk;
    });
    app.process().stderr.on("data", (chunk) => {
      logs += chunk;
    });
    const first = await app.firstWindow();
    const firstWindowMs = Math.round(performance.now() - started);
    let page;
    if (mode === "cold") {
      page = await setupAdministrator(app, await accountPage(app), {
        username: "coldprobe",
        displayName: "Cold probe",
        password: "Cold-probe-123!",
      });
    } else {
      await first.waitForFunction(() => !!window.modera);
      if (
        !(await first.evaluate(
          async () => !!(await window.modera.userAccounts.session()).user,
        ))
      )
        await first.evaluate(() =>
          window.modera.userAccounts.login("coldprobe", "Cold-probe-123!"),
        );
      page = await workspacePage(app);
    }
    await expect(page.locator(".workspace")).toBeVisible({ timeout: 30000 });
    await expect(
      page.getByRole("textbox", { name: "消息", exact: true }),
    ).toBeEditable({ timeout: 30000 });
    const editableMs = Math.round(performance.now() - started);
    const activePlugins = await page.evaluate(async () => {
      const state = await window.modera.plugins.list(
        (await window.modera.projects.list()).activeId,
      );
      return state.plugins
        .filter((plugin) => plugin.state === "active")
        .map((plugin) => plugin.manifest.id);
    });
    expect(activePlugins).toEqual(
      expect.arrayContaining(shipped.plugins.map((plugin) => plugin.id)),
    );
    const stageLine = logs
      .split(/\r?\n/)
      .find((line) => line.includes("[pal.startup]"));
    expect(stageLine).toBeDefined();
    const stages = JSON.parse(
      stageLine.slice(
        stageLine.indexOf("[pal.startup]") + "[pal.startup]".length,
      ),
    );
    expect(stages.map((item) => item.stage)).toEqual(
      expect.arrayContaining(["bundled-prepared", "services-initialized"]),
    );
    await expect(readdir(join(data, "bundled-plugins"))).rejects.toHaveProperty(
      "code",
      "ENOENT",
    );
    expect(logs).not.toContain('"phase":"bundled.prepare"');
    results.push({ mode, firstWindowMs, editableMs, stages, activePlugins });
    await writeFile(join(artifacts, mode + ".log"), logs);
    await app.close();
    app = undefined;
  }
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      { results, performanceAssessment: "measurement-only" },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ artifacts, results }));
} finally {
  await app?.close();
  const checked = relative(resolve(tmpdir()), resolve(data));
  if (!checked || checked.startsWith("..") || isAbsolute(checked))
    throw new Error("Unsafe test cleanup");
  await rm(data, { recursive: true, force: true });
}
