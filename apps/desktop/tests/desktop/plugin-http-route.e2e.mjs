import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-http-route-"));
const directory = join(data, "fixture");
const id = "test.http-route";
await mkdir(join(directory, "ui"), { recursive: true });
await writePluginPackage(directory, {
  id,
  name: "HTTP route acceptance",
  main: "index.cjs",
  provides: { [`${id}.data`]: { contract: "test.counter", apiVersion: 1 } },
  consumes: {
    self: {
      contract: "test.counter",
      apiVersion: 1,
      autoBind: true,
      optional: true,
    },
  },
  frontends: { settings: { root: "ui", entry: "settings.html" } },
  settings: { title: "HTTP route acceptance", frontend: "settings" },
  httpRoutes: [
    {
      frontend: "settings",
      path: "counter/state",
      method: "GET",
      service: "self",
      operation: "get",
    },
    {
      frontend: "settings",
      path: "counter/action",
      method: "POST",
      service: "self",
      operation: "add",
    },
  ],
});
await writeFile(
  join(directory, "index.cjs"),
  `exports.activate=async()=>{
  let value=0;
  return {services:{"${id}.data":{contract:"test.counter",apiVersion:1,methods:{
    get:{call:async()=>({value})},
    add:{call:async(input)=>({value:value+=Number(input.amount||0)})}
  }}}};
};`,
);
await writeFile(
  join(directory, "ui/settings.html"),
  "<!doctype html><meta charset=utf-8><p>Route fixture</p>",
);
let app;
try {
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: data,
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "routetest",
    password: "Route-test-123!",
    displayName: "Route acceptance",
  });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, directory);
  expect(
    await page.evaluate(() => window.yomni.plugins.importDirectory()),
  ).toMatchObject({ ok: true });
  expect(
    await page.evaluate(async (pluginId) => {
      const ticket = await window.yomni.plugins.prepareEnable(pluginId, true);
      return ticket.ok
        ? window.yomni.plugins.setEnabled(pluginId, true, ticket.value.token)
        : ticket;
    }, id),
  ).toMatchObject({ ok: true });
  const surface = await page.evaluate(async (pluginId) => {
    const mounted = await window.yomni.surfaces.mount({
      kind: "settings",
      id: pluginId,
      projectId: null,
      locale: "en",
    });
    await window.yomni.surfaces.layout(mounted, {
      x: 400,
      y: 160,
      width: 640,
      height: 500,
      visible: true,
      mode: "light",
      colors: { page: "#fff", ink: "#111", card: "#fff" },
    });
    return mounted;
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
                (item) =>
                  item.getURL().startsWith("yomni-plugin-ui://") &&
                  item.getURL().includes("settings.html"),
              )?.id,
        );
        return !!guest;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  const result = await app.evaluate(
    ({ webContents }, guestId) =>
      webContents.fromId(guestId).executeJavaScript(`(async()=>{
      const get=async()=>({status:(await fetch('/__yomni_api__/counter/state')).status,
        data:await (await fetch('/__yomni_api__/counter/state')).json()});
      const before=await get();
      const posted=await fetch('/__yomni_api__/counter/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({amount:2})});
      const viaService=await yomniPlugin.services.call('self','get',{});
      const unknown=await fetch('/__yomni_api__/counter/unknown');
      return {before,postStatus:posted.status,postedData:await posted.json(),viaService,unknown:unknown.status};
    })()`),
    guest,
  );
  expect(result).toEqual({
    before: { status: 200, data: { value: 0 } },
    postStatus: 200,
    postedData: { value: 2 },
    viaService: { value: 2 },
    unknown: 400,
  });
  await page.evaluate((mounted) => window.yomni.surfaces.close(mounted), surface);
  console.log(
    "Plugin HTTP route and frontend service bridge acceptance passed.",
  );
} finally {
  await app?.close();
}
