import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const root = await mkdtemp(join(tmpdir(), "modera-development-desktop-"));
const bridge = join(root, "bridge"),
  data = join(root, "data");
await mkdir(bridge);
await mkdir(data);
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_DATA_DIR: data,
  MODERA_DEV_BRIDGE_DIR: bridge,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const application = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await application.firstWindow();
  await page.waitForFunction(() => !!window.modera?.plugins);
  let confirmations = 0;
  await application.evaluate(({ dialog }) => {
    globalThis.__developmentConfirmations = 0;
    dialog.showMessageBox = async () => {
      globalThis.__developmentConfirmations++;
      return { response: 0, checkboxChecked: false };
    };
  });
  await expect
    .poll(async () => {
      try {
        return JSON.parse(await readFile(join(bridge, "session.json"), "utf8"))
          .url;
      } catch {
        return "";
      }
    })
    .not.toBe("");
  const descriptor = JSON.parse(
    await readFile(join(bridge, "session.json"), "utf8"),
  );
  async function deploy(name, broken = false) {
    const directory = join(root, name);
    await mkdir(join(directory, "ui"), { recursive: true });
    const manifest = {
      apiVersion: 1,
      id: "example.development",
      name: "Development panel",
      version: "1.0.0",
      activationScope: "global",
      main: "index.cjs",
      permissions: [],
      declarations: {
        provides: {
          ui: [{ id: "example.development.panel", slot: "pal.ui.panel" }],
        },
      },
      extensions: ["pal.ui.panel"],
      frontends: { main: { root: "ui", entry: "index.html" } },
    };
    await writePluginPackage(join(directory), manifest);
    await writeFile(
      join(directory, "index.cjs"),
      broken
        ? "exports.activate = () => { throw new Error('broken activation'); };"
        : `exports.activate = () => ({ui:[{id:'example.development.panel',slot:'pal.ui.panel',frontend:'main',launcher:{title:'Development panel',icon:'box'},requiredPermissions:[],render:async()=>({title:'Development panel',children:[],data:{revision:'${name}'}})}]});`,
    );
    await writeFile(
      join(directory, "ui/index.html"),
      `<html><body>development-${name}</body></html>`,
    );
    const response = await fetch(descriptor.url + "/deploy", {
      method: "POST",
      headers: { Authorization: `Bearer ${descriptor.token}` },
      body: JSON.stringify({
        clientId: "desktop-fixture",
        directories: [directory],
      }),
    });
    return { status: response.status, body: await response.json() };
  }
  expect((await deploy("first")).status).toBe(200);
  const snapshot = await page.evaluate(async () =>
    window.modera.plugins.list(
      (await window.modera.projects.list()).activeId ?? "",
    ),
  );
  expect(
    snapshot.plugins.find((p) => p.manifest.id === "example.development")
      ?.state,
  ).toBe("active");
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page.getByRole("button", { name: /Development panel/ }).click();
  const guestText = () =>
    application.evaluate(async ({ webContents }) => {
      const guest = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith("df-plugin-ui:"));
      return guest ? guest.executeJavaScript("document.body.innerText") : "";
    });
  await expect.poll(guestText).toContain("development-first");
  expect((await deploy("second")).status).toBe(200);
  await expect.poll(guestText).toContain("development-second");
  expect((await deploy("broken", true)).status).toBe(400);
  await expect.poll(guestText).toContain("development-second");
  expect(
    await application.evaluate(() => globalThis.__developmentConfirmations),
  ).toBe(1);
  expect(
    (
      await fetch(descriptor.url + "/detach", {
        method: "POST",
        headers: { Authorization: `Bearer ${descriptor.token}` },
        body: JSON.stringify({ clientId: "desktop-fixture" }),
      })
    ).status,
  ).toBe(200);
  const after = await page.evaluate(async () =>
    window.modera.plugins.list(
      (await window.modera.projects.list()).activeId ?? "",
    ),
  );
  expect(
    after.plugins.some((p) => p.manifest.id === "example.development"),
  ).toBe(false);
  const evidence = resolve(
    "artifacts",
    `development-desktop-${Date.now()}.json`,
  );
  await writeFile(
    evidence,
    JSON.stringify(
      {
        passed: true,
        nativeFrontendReload: true,
        activationRollback: true,
        confirmations: 1,
        detached: true,
        data,
      },
      null,
      2,
    ),
  );
  console.log(`Development desktop acceptance passed: ${evidence}`);
} finally {
  await application.close();
}
