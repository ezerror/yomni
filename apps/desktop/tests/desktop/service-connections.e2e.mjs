import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createTestRenderer } from "./dev-renderer.mjs";

// Standard packages, real runtime handles and list IPC; no production special cases.
const artifacts = resolve(
  "artifacts/desktop",
  `service-connections-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const root = join(artifacts, "plugins"),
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
      pal: {
        id,
        apiVersion: 1,
        runtime: "node",
        manifest: "./pal-manifest.json",
      },
    }),
  );
  await writeFile(
    join(dir, "pal-manifest.json"),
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
await writeFile(
  defaults,
  JSON.stringify({
    version: 1,
    profile: "default",
    profiles: {
      default: {
        plugins: Object.fromEntries(
          [
            "example.alpha",
            "example.beta",
            "example.viewer",
            "example.version",
            "example.missing",
            "example.ambiguous",
          ].map((id) => [id, { enabled: true }]),
        ),
        services: Object.fromEntries(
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
  }),
);
const renderer = await createTestRenderer(data);
const env = {
  ...process.env,
  PAL_TEST_DATA: data,
  PAL_DATA_DIR: data,
  PAL_TEST_CLOSE_DIALOG: "1",
  PAL_PLUGINS_DIR: root,
  PAL_TRUSTED_CORE_PLUGINS_DIR: root,
  PAL_DEFAULT_CONFIG: defaults,
  ELECTRON_RENDERER_URL: renderer.resolvedUrls.local[0],
};
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const errors = [],
  stderr = [],
  screenshots = [];
async function select(id) {
  if (await page.locator(".mu-extension-back").count())
    await page.locator(".mu-extension-back").click();
  await page
    .getByRole("textbox", { name: /Search extensions|搜索扩展/ })
    .fill(id);
  const item = page.locator(".mu-extension-catalog-item");
  await expect(item).toHaveCount(1);
  await item.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".mu-extension-detail-header")).toBeVisible();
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
  const catalog = page.locator(".mu-extension-access-catalog");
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
      const ticket = await window.pal.plugins.prepareEnable(id, null, enabled);
      return ticket.ok
        ? window.pal.plugins.setEnabled(id, null, enabled, ticket.value.token)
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
  await account.waitForFunction(() => !!window.pal?.userAccounts);
  await account.evaluate(() =>
    window.pal.userAccounts.setup({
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
  const initial = await page.evaluate(() => window.pal.plugins.list(null));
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
    window.pal.plugins.commandExecute({
      id: "example.viewer.probe",
      projectId: "default",
      sessionId: "",
    }),
  );
  assert.equal(
    JSON.parse(await readFile(resultFile, "utf8")).provider,
    "example.alpha",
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
      .locator(".mu-extension-access-provider")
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
  await expect(requested.locator(".mu-extension-access-row")).toHaveCount(1);
  await search.press("Escape");
  await expect(search).toHaveValue("");
  const details = requested.locator(".mu-extension-access-details");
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
      .locator(".mu-extension-access-provider")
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
