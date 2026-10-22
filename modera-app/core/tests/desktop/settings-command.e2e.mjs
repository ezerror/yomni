import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "pal-settings-command-"));
const directory = join(data, "fixture");
const id = "test.settings-command";
const command = {
  id: id + ".echo",
  title: "Echo",
  readOnly: true,
  requiredPermissions: [],
  inputSchema: { type: "object" },
};
await mkdir(join(directory, "ui"), { recursive: true });
await writePluginPackage(directory, {
  id,
  name: "Settings command acceptance",
  main: "index.cjs",
  activationScope: "global",
  contributions: ["commands"],
  declarations: {
    provides: { commands: [command] },
    consumes: {
      commands: [
        {
          id: "pal.frontend.settings",
          reason: "Settings configuration acceptance",
        },
      ],
    },
  },
  config: { greeting: { type: "string", title: "Greeting", default: "hello" } },
  frontends: { settings: { root: "ui", entry: "settings.html" } },
  settings: { title: "Settings command acceptance", frontend: "settings" },
});
await writeFile(
  join(directory, "index.cjs"),
  `exports.activate=async()=>({
  commands:[{...${JSON.stringify(command)},run:async(input)=>input}],
  settings:{commands:[${JSON.stringify(command.id)}]}
});`,
);
await writeFile(
  join(directory, "ui/settings.html"),
  "<html><body>Settings command acceptance</body></html>",
);
let app;
try {
  const env = {
    ...process.env,
    MODERA_TEST_DATA: data,
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "settingstest",
    password: "Settings-test-123!",
    displayName: "Settings acceptance",
  });
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, directory);
  expect(
    await page.evaluate(() => window.modera.plugins.importDirectory()),
  ).toMatchObject({ ok: true });
  expect(
    await page.evaluate(async (id) => {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) return ticket;
      return window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }, id),
  ).toMatchObject({ ok: true });
  const surface = await page.evaluate(async (id) => {
    const surface = await window.modera.surfaces.mount({
      kind: "settings",
      id,
      projectId: null,
      locale: "en",
    });
    await window.modera.surfaces.layout(surface, {
      x: 400,
      y: 160,
      width: 640,
      height: 500,
      visible: true,
      mode: "light",
      colors: { page: "#ffffff", ink: "#111111", card: "#ffffff" },
    });
    return surface;
  }, id);
  let guest;
  await expect
    .poll(
      async () => {
        guest = await app.evaluate(
          ({ webContents }) =>
            webContents
              .getAllWebContents()
              .find(
                (w) =>
                  w.getURL().startsWith("df-plugin-ui://") &&
                  w.getURL().includes("settings.html"),
              )?.id,
        );
        return !!guest;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  const execute = (code) =>
    app.evaluate(
      ({ webContents }, { guest, code }) =>
        webContents.fromId(guest).executeJavaScript(code),
      { guest, code },
    );
  expect(
    await execute(
      `palPlugin.command.execute(${JSON.stringify(command.id)},{text:"a\\nb"})`,
    ),
  ).toEqual({ text: "a\nb" });
  expect(await execute("typeof palPlugin.settings.action")).toBe("undefined");
  expect(
    await execute(
      `palPlugin.command.execute(${JSON.stringify(id + ".unknown")},{}).then(()=>false,()=>true)`,
    ),
  ).toBe(true);
  expect(
    await execute(
      `(async()=>{const s=await palPlugin.settings.read();await palPlugin.settings.save(s.revision,{greeting:"saved"});return (await palPlugin.settings.read()).values.greeting})()`,
    ),
  ).toBe("saved");
  await page.evaluate(
    (surface) => window.modera.surfaces.close(surface),
    surface,
  );
  console.log(
    "Settings desktop acceptance passed: command, rejection, config read/save, no old action bridge.",
  );
} finally {
  await app?.close();
}
