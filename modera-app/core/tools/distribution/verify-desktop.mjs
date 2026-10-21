import { _electron as electron, expect } from "@playwright/test";
import { cp, mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { resolve, join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { verifyBundledProduct } from "./bundled-product.mjs";

if (!process.argv[2])
  throw new Error("Usage: verify-desktop.mjs <portable-directory>");
const source = resolve(process.argv[2]);
const testRoot = await mkdtemp(join(tmpdir(), "pal-packaged-verification-"));
const product = join(testRoot, "product");
const evidence = resolve("artifacts/desktop", "packaged-" + Date.now());
await mkdir(evidence, { recursive: true });
await cp(source, product, { recursive: true });
const result = { passed: false, source, evidence, steps: [] };
const errors = [];
let app;
let page;
const unwrap = (value) => {
  if (value?.ok === false) throw new Error(JSON.stringify(value.error));
  return value?.ok === true ? value.value : value;
};
async function launch() {
  const env = {
    ...process.env,
    MODERA_DATA_DIR: join(testRoot, "profile"),
    ELECTRON_RENDERER_URL: "",
    NODE_PATH: "",
  };
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "MODERA_PLUGINS_DIR",
    "MODERA_DEFAULT_CONFIG",
    "MODERA_CONFIG",
    "MODERA_TRUSTED_CORE_PLUGINS_DIR",
  ])
    delete env[key];
  app = await electron.launch({
    executablePath: join(product, "Modera.exe"),
    cwd: testRoot,
    env,
  });
  app.process().stderr?.on("data", (data) => {
    if (
      /ReferenceError|ERR_MODULE_NOT_FOUND|UnhandledPromiseRejection/.test(
        String(data),
      )
    )
      errors.push(String(data));
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera?.userAccounts);
  await page.evaluate(async () => {
    const session = await window.modera.userAccounts.session();
    if (session.setupRequired)
      await window.modera.userAccounts.setup({
        username: "verification",
        displayName: "Verification",
        password: "VerificationPass123!",
      });
    else if (!session.user)
      await window.modera.userAccounts.login(
        "verification",
        "VerificationPass123!",
      );
  });
  await expect
    .poll(
      () =>
        app
          .windows()
          .some(
            (window) =>
              window.url().includes("index.html") &&
              !window.url().endsWith("#account"),
          ),
      { timeout: 30000 },
    )
    .toBe(true);
  page = app
    .windows()
    .find(
      (window) =>
        window.url().includes("index.html") &&
        !window.url().endsWith("#account"),
    );
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable({ timeout: 30000 });
  const actual = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    path: app.getAppPath(),
    data: app.getPath("userData"),
  }));
  expect(actual.packaged).toBe(true);
  expect(actual.path.startsWith(product)).toBe(true);
  expect(actual.data).toBe(join(testRoot, "profile"));
}
async function list() {
  return page.evaluate(async () =>
    window.modera.plugins.list((await window.modera.projects.list()).activeId),
  );
}
try {
  const verified = await verifyBundledProduct(product, join(testRoot, "cache"));
  await launch();
  const initial = await list();
  await writeFile(
    join(evidence, "plugins.json"),
    JSON.stringify(initial, null, 2),
  );
  expect(
    initial.plugins
      .filter((item) => item.manifest.kind !== "skill")
      .map((item) => item.manifest.id)
      .sort(),
  ).toEqual(verified.lock.plugins.map((item) => item.id).sort());
  expect(
    initial.plugins.find((item) => item.manifest.id === "pal.find-skills")
      ?.manifest.kind,
  ).toBe("skill");
  for (const entry of verified.lock.plugins) {
    const plugin = initial.plugins.find(
      (item) => item.manifest.id === entry.id,
    );
    expect(plugin?.manifest.version).toBe(entry.version);
    if (plugin?.state !== "active")
      errors.push(`${entry.id}: ${plugin?.error ?? plugin?.state}`);
  }
  result.steps.push(
    "Default locked plugin inventory matches outside checkout; activation failures are recorded separately",
  );
  const id = "example.delivery-fixture";
  const manifest = {
    apiVersion: 1,
    id,
    name: "Delivery fixture",
    version: "1.0.0",
    main: "dist/index.cjs",
    permissions: [],
    declarations: {},
  };
  const bytes = gzipSync(
    JSON.stringify({
      format: 1,
      compatibility: {
        minHostVersion: "0.1.0",
        maxHostVersion: "1.0.0",
        platforms: ["any"],
      },
      files: {
        "plugin.json": Buffer.from(JSON.stringify(manifest)).toString("base64"),
        "dist/index.cjs": Buffer.from("exports.activate=()=>({});").toString(
          "base64",
        ),
      },
    }),
  );
  const fixture = join(testRoot, "delivery.moderax");
  await writeFile(fixture, bytes);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, fixture);
  unwrap(
    await page.evaluate(() => window.modera.plugins.market.importPackage()),
  );
  const ticket = unwrap(
    await page.evaluate(
      (id) => window.modera.plugins.prepareEnable(id, null, true),
      id,
    ),
  );
  unwrap(
    await page.evaluate(
      ({ id, token }) =>
        window.modera.plugins.setEnabled(id, null, true, token),
      { id, token: ticket.token },
    ),
  );
  expect(
    (await list()).plugins.find((item) => item.manifest.id === id)?.state,
  ).toBe("active");
  await app.close();
  app = undefined;
  await launch();
  expect(
    (await list()).plugins.find((item) => item.manifest.id === id)?.state,
  ).toBe("active");
  unwrap(await page.evaluate((id) => window.modera.plugins.remove(id), id));
  expect((await list()).plugins.some((item) => item.manifest.id === id)).toBe(
    false,
  );
  result.steps.push(
    "Controlled independent package installs, enables, survives restart and uninstalls",
  );
  await page.screenshot({ path: join(evidence, "desktop.png") });
  await app.close();
  app = undefined;
  const entry = verified.lock.plugins[0];
  const file = join(product, "resources/plugin-packages", entry.package);
  const changed = await readFile(file);
  changed[changed.length - 1] ^= 1;
  await writeFile(file, changed);
  await expect(
    verifyBundledProduct(product, join(testRoot, "tampered-cache")),
  ).rejects.toThrow();
  result.steps.push(
    "Product tampering is rejected by the runtime package decoder",
  );
  expect(errors).toEqual([]);
  result.passed = true;
} catch (error) {
  result.error = String(error.stack ?? error);
  process.exitCode = 1;
  await page
    ?.screenshot({ path: join(evidence, "failure.png") })
    .catch(() => {});
} finally {
  await app?.close();
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify({ ...result, errors }, null, 2),
  );
  const inside = relative(resolve(tmpdir()), testRoot);
  if (!inside || inside.startsWith("..") || isAbsolute(inside))
    throw new Error("Unsafe product verification directory");
  await rm(testRoot, { recursive: true, force: true });
  console.log(
    "Packaged acceptance " +
      (result.passed ? "passed: " : "failed: ") +
      evidence,
  );
}
