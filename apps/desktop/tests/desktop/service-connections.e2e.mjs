import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createTestRenderer } from "./dev-renderer.mjs";
import { parse } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

// Standard packages, real runtime handles and list IPC; no production special cases.
const artifacts = resolve(
  "artifacts/desktop",
  `service-connections-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
// Give this product UI fixture its real data owners, then add ordinary independent packages.
const root = await prepareBundledPlugins(undefined, join(artifacts, "bundled")),
  resultFile = join(artifacts, "actual-provider.json");
const contract = "example.connection-records";
async function plugin(
  id,
  title,
  declaration,
  main = "exports.activate = async () => ({});",
) {
  const dir = join(root, id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: id.replaceAll(".", "-"),
      version: "1.0.0",
      type: "commonjs",
      exports: "./index.cjs",
      yomni: {
        id,
        apiVersion: 1,
        runtime: "node",
        manifest: "./yomni-manifest.json",
      },
    }),
  );
  await writeFile(
    join(dir, "yomni-manifest.json"),
    JSON.stringify({
      title,
      permissions: [],
      declarations: {},
      ...declaration,
    }),
  );
  await writeFile(join(dir, "index.cjs"), main);
}
for (const [id, title] of [
  ["example.alpha", "Alpha Records"],
  ["example.beta", "Beta Records"],
]) {
  await plugin(
    id,
    title,
    {
      provides: { [id + ".records"]: { contract, apiVersion: 1 } },
      declarations: {
        provides: {
          access: [
            {
              id: id + ".list",
              title: "List records",
              description: "Read records from the connected provider",
              effect: "read",
              scope: "project",
              target: { kind: "service-method", contract, operation: "list" },
              locales: {
                zh: {
                  title: "读取记录",
                  description: "从实际连接的提供方读取记录",
                },
              },
            },
          ],
        },
      },
    },
    `exports.activate = async () => ({ services: { ${JSON.stringify(id + ".records")}: { contract: ${JSON.stringify(contract)}, apiVersion: 1, methods: { list: { call: async () => ${JSON.stringify(id)} } } } } });`,
  );
}
const command = {
  id: "example.viewer.probe",
  title: "Probe connection",
  visibility: "public",
  readOnly: true,
  accountMenu: { title: "Probe connection" },
  requiredPermissions: [],
  inputSchema: { type: "object" },
};
await plugin(
  "example.viewer",
  "Connection Viewer",
  {
    consumes: { records: { contract, apiVersion: 1, optional: true } },
    declarations: {
      provides: { commands: [command] },
    },
  },
  `const { writeFile } = require("node:fs/promises"); exports.activate = async context => ({ commands: [{ ...${JSON.stringify(command)}, run: async () => { await writeFile(${JSON.stringify(resultFile)}, JSON.stringify({ provider: await context.services.records.call("list") })); } }] });`,
);
const dynamicCommand = {
  ...command,
  id: "example.dynamic.probe",
  title: "Probe concurrent connections",
};
await plugin(
  "example.dynamic",
  "Concurrent Viewer",
  {
    consumes: {
      records: {
        contract,
        apiVersion: 1,
        optional: true,
        autoBind: true,
        bindingMode: "dynamic",
      },
    },
    declarations: { provides: { commands: [dynamicCommand] } },
  },
  `const { writeFile } = require("node:fs/promises"); exports.activate = async context => ({ commands: [{ ...${JSON.stringify(dynamicCommand)}, run: async () => {
  const handles = await Promise.all(["example.alpha","example.beta"].map(provider => context.selectService("records", {provider,service:provider+".records"})));
  await writeFile(${JSON.stringify(resultFile + ".dynamic")},JSON.stringify(await Promise.all(handles.map(handle=>handle.call("list",{})))));
} }] });`,
);
await plugin("example.version", "Version Viewer", {
  consumes: { records: { contract, apiVersion: 2, optional: true } },
});
await plugin("example.missing", "Missing Viewer", {
  consumes: {
    records: {
      contract: "example.absent",
      apiVersion: 1,
      optional: true,
      autoBind: true,
    },
  },
});
await plugin("example.ambiguous", "Ambiguous Viewer", {
  consumes: {
    records: { contract, apiVersion: 1, optional: true, autoBind: true },
  },
});
const defaults = join(artifacts, "defaults.yml");
const imageCommand = {
  ...command,
  id: "example.images.probe",
  title: "Inspect image bytes",
  requiredPermissions: ["yomni.fs.read"],
};
await plugin(
  "example.images",
  "Image decoder consumer",
  {
    permissions: ["yomni.fs.read"],
    consumes: {
      codec: {
        contract: "yomni.platform.image-codec",
        apiVersion: 1,
        autoBind: true,
      },
    },
    declarations: { provides: { commands: [imageCommand] } },
  },
  `const { writeFile } = require("node:fs/promises"); exports.activate = async context => ({ commands: [{ ...${JSON.stringify(imageCommand)}, run: async () => {
  const valid = await context.services.codec.call("inspect", { bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64") });
  const invalid = await context.services.codec.call("inspect", { bytes: Buffer.from("89504e470d0a1a0a", "hex") });
  await writeFile(${JSON.stringify(resultFile + ".images")}, JSON.stringify({valid, invalid}));
} }] });`,
);
const productComposition = parse(
  await readFile(resolve("config/default.yml"), "utf8"),
).profiles.default;
await writeFile(
  defaults,
  JSON.stringify({
    version: 1,
    profile: "default",
    profiles: {
      default: {
        ...productComposition,
        plugins: {
          ...productComposition.plugins,
          ...Object.fromEntries(
            [
              "example.alpha",
              "example.beta",
              "example.viewer",
              "example.version",
              "example.missing",
              "example.ambiguous",
              "example.dynamic",
              "example.images",
            ].map((id) => [id, { enabled: true }]),
          ),
        },
        services: {
          ...productComposition.services,
          ...Object.fromEntries(
            ["example.viewer", "example.version"].map((id) => [
              id,
              {
                records: {
                  provider: "example.alpha",
                  service: "example.alpha.records",
                },
              },
            ]),
          ),
        },
      },
    },
  }),
);
const renderer = await createTestRenderer(data);
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  YOMNI_TEST_CLOSE_DIALOG: "1",
  YOMNI_PLUGINS_DIR: root,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: root,
  YOMNI_DEFAULT_CONFIG: defaults,
  ELECTRON_RENDERER_URL: renderer.resolvedUrls.local[0],
};
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const errors = [],
  stderr = [],
  screenshots = [];
async function select(id) {
  if (await page.locator(".yomni-extension-back").count())
    await page.locator(".yomni-extension-back").click();
  await page
    .getByRole("textbox", { name: /Search extensions|搜索扩展/ })
    .fill(id);
  const item = page.locator(".yomni-extension-catalog-item");
  await expect(item).toHaveCount(1);
  await item.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
}
async function appearance(locale, mode, width = 1400) {
  await page.setViewportSize({ width, height: 1000 });
  await page.evaluate(
    async ({ locale, mode }) => {
      const { i18n } = await import("/src/i18n/index.ts");
      const theme = await import("/src/app/theme.ts");
      await i18n.changeLanguage(locale);
      theme.saveThemePreferences({ ...theme.readThemePreferences(), mode });
    },
    { locale, mode },
  );
  await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
}
async function screenshot(name) {
  const catalog = page.locator(".yomni-extension-access-catalog");
  await catalog.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(450);
  const path = join(artifacts, `${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  screenshots.push(path);
  assert(
    !(await catalog.evaluate((el) => el.scrollWidth > el.clientWidth + 1)),
    "No horizontal overflow",
  );
}
async function setPlugin(id, enabled) {
  const result = await page.evaluate(
    async ({ id, enabled }) => {
      const ticket = await window.yomni.plugins.prepareEnable(id, enabled);
      return ticket.ok
        ? window.yomni.plugins.setEnabled(id, enabled, ticket.value.token)
        : ticket;
    },
    { id, enabled },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
}
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  app
    .process()
    .stderr?.on(
      "data",
      (chunk) => (stderr.push(String(chunk)), console.error(String(chunk))),
    );
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  await account.evaluate(() =>
    window.yomni.userAccounts.setup({
      username: "connections",
      displayName: "Connections",
      password: "fixture-connections-123",
    }),
  );
  await expect
    .poll(
      async () => {
        page = app
          .windows()
          .find(
            (p) =>
              p.url().startsWith(renderer.resolvedUrls.local[0]) &&
              !p.url().endsWith("#account"),
          );
        return (
          !!page &&
          (await page
            .locator(".activity-bar")
            .isVisible()
            .catch(() => false))
        );
      },
      { timeout: 60000 },
    )
    .toBe(true);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(() =>
    window.yomni.plugins.commandExecute({
      id: "example.images.probe",
      projectId: "default",
      sessionId: "",
    }),
  );
  assert.deepEqual(JSON.parse(await readFile(resultFile + ".images", "utf8")), {
    valid: { empty: false, width: 1, height: 1 },
    invalid: { empty: true, width: 0, height: 0 },
  });
  const initial = await page.evaluate(() => window.yomni.plugins.list(null));
  await writeFile(
    join(artifacts, "initial-connections.json"),
    JSON.stringify(initial, null, 2),
  );
  const connection = (id) =>
    initial.plugins.find((p) => p.manifest.id === id)?.serviceConnections[0];
  assert.equal(connection("example.viewer")?.state, "connected");
  assert.equal(connection("example.viewer").binding.provider, "example.alpha");
  for (const [id, state] of [
    ["example.version", "version-mismatch"],
    ["example.missing", "provider-missing"],
    ["example.ambiguous", "binding-ambiguous"],
  ])
    assert.equal(connection(id)?.state, state);
  await page.evaluate(() =>
    window.yomni.plugins.commandExecute({
      id: "example.viewer.probe",
      projectId: "default",
      sessionId: "",
    }),
  );
  assert.equal(
    JSON.parse(await readFile(resultFile, "utf8")).provider,
    "example.alpha",
  );
  await page.evaluate(() =>
    window.yomni.plugins.commandExecute({
      id: "example.dynamic.probe",
      projectId: "default",
      sessionId: "",
    }),
  );
  assert.deepEqual(
    JSON.parse(await readFile(resultFile + ".dynamic", "utf8")),
    ["example.alpha", "example.beta"],
  );
  const concurrent = (
    await page.evaluate(() => window.yomni.plugins.list(null))
  ).plugins.find((p) => p.manifest.id === "example.dynamic").serviceConnections;
  assert.deepEqual(concurrent.map((value) => value.binding.provider).sort(), [
    "example.alpha",
    "example.beta",
  ]);
  assert(
    concurrent.every(
      (value) => value.state === "connected" && value.selection === "operation",
    ),
  );
  await appearance("en", "dark");
  await page
    .getByRole("button", { name: "Plugins", exact: true })
    .first()
    .click();
  await select("example.viewer");
  const requested = page.locator('[data-access-role="requested"]');
  await expect(
    requested
      .locator(".yomni-extension-access-provider")
      .getByText("Alpha Records", { exact: true }),
  ).toBeVisible();
  await expect(requested.getByText("Connected", { exact: true })).toBeVisible();
  await expect(
    requested.getByText("Beta Records", { exact: true }),
  ).toHaveCount(0);
  await screenshot("01-selected-alpha-en-dark");
  const search = page.getByRole("textbox", {
    name: "Search capabilities",
    exact: true,
  });
  await search.fill("Alpha Records");
  await expect(requested.locator(".yomni-extension-access-row")).toHaveCount(1);
  await search.press("Escape");
  await expect(search).toHaveValue("");
  const details = requested.locator(".yomni-extension-access-details");
  await details.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open", "");
  await page.keyboard.press("Enter");
  await expect(details).not.toHaveAttribute("open", "");
  await setPlugin("example.alpha", false);
  await expect(
    requested.locator('[data-connection-state="provider-disabled"]'),
  ).toBeVisible();
  await expect(
    requested
      .locator(".yomni-extension-access-provider")
      .getByText("Alpha Records", { exact: true }),
  ).toBeVisible();
  await screenshot("02-disabled-alpha-en-dark");
  await setPlugin("example.alpha", true);
  await expect(
    requested.locator('[data-connection-state="restart-required"]'),
  ).toBeVisible();
  await screenshot("03-stale-static-connection");
  await setPlugin("example.viewer", false);
  await setPlugin("example.viewer", true);
  await expect(requested.getByText("Connected", { exact: true })).toBeVisible();
  await appearance("zh-CN", "light");
  await select("example.version");
  await expect(
    requested.getByText(/需要版本 2，当前提供方为版本 1/),
  ).toBeVisible();
  await screenshot("04-version-mismatch-zh-light");
  await appearance("zh-CN", "dark", 760);
  await select("example.missing");
  await expect(
    requested.locator('[data-connection-state="provider-missing"]'),
  ).toBeVisible();
  await expect(requested.getByText("可选", { exact: true })).toBeVisible();
  await screenshot("05-missing-optional-zh-narrow");
  await select("example.ambiguous");
  await expect(
    requested.locator('[data-connection-state="binding-ambiguous"]'),
  ).toBeVisible();
  await screenshot("06-ambiguous-zh-narrow");
  await appearance("en", "dark");
  await select("example.dynamic");
  await expect(
    requested.locator('[data-connection-state="selection-expired"]'),
  ).toBeVisible();
  await page.evaluate(() =>
    window.yomni.plugins.commandExecute({
      id: "example.dynamic.probe",
      projectId: "default",
      sessionId: "",
    }),
  );
  for (const name of ["Alpha Records", "Beta Records"])
    await expect(
      requested
        .locator(".yomni-extension-access-provider")
        .getByText(name, { exact: true }),
    ).toBeVisible();
  await expect(requested.getByText("Connected", { exact: true })).toHaveCount(
    2,
  );
  await screenshot("07-concurrent-selected-providers");
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        screenshots,
        pageErrors: errors,
        actualProvider: "example.alpha",
        checks: [
          "explicit binding with two candidates",
          "disabled provider",
          "static reconnect",
          "API mismatch",
          "optional missing",
          "automatic ambiguity",
          "two explicit concurrent providers share one declared dynamic alias",
          "English/Chinese dark/light narrow",
          "keyboard search/disclosure",
        ],
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ artifacts, screenshots, pageErrors: errors }, null, 2),
  );
} catch (error) {
  console.error(error);
  await writeFile(
    join(artifacts, "failure-error.txt"),
    String(error.stack ?? error),
  );
  if (page) {
    await page.screenshot({ path: join(artifacts, "failure.png") });
    await writeFile(
      join(artifacts, "failure.txt"),
      await page.locator("body").innerText(),
    );
  }
  throw error;
} finally {
  await writeFile(join(artifacts, "stderr.log"), stderr.join(""));
  await page?.waitForTimeout(600).catch(() => {});
  await app?.close();
  await renderer.close();
}
