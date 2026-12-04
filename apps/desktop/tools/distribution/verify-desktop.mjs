import {
  workbenchPage,
  prepareAccount,
  nativeContributionCall,
  nativeServiceCall,
} from "../../tests/desktop/native-services.mjs";
import { localAuthFixture } from "../../tests/desktop/local-auth-fixture.mjs";
import { _electron as electron, expect } from "@playwright/test";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  rm,
  appendFile,
} from "node:fs/promises";
import { resolve, join, relative, isAbsolute, delimiter } from "node:path";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { c } from "tar";
import { parse, stringify } from "yaml";
import { verifyBundledProduct } from "./bundled-product.mjs";

if (!process.argv[2])
  throw new Error("Usage: verify-desktop.mjs <portable-directory>");
const source = resolve(process.argv[2]);
const testRoot = await mkdtemp(join(tmpdir(), "yomni-packaged-verification-"));
const product = join(testRoot, "product");
const evidence = resolve("artifacts/desktop", "packaged-" + Date.now());
await mkdir(evidence, { recursive: true });
await cp(source, product, { recursive: true });
const result = { passed: false, source, evidence, steps: [] };
const errors = [];
let app;
let page;
let auth;
function runtimeEnvironment() {
  const env = {
    ...process.env,
    YOMNI_DATA_DIR: join(testRoot, "profile"),
    ELECTRON_RENDERER_URL: "",
    NODE_PATH: "",
  };
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "YOMNI_PLUGINS_DIR",
    "YOMNI_DEFAULT_CONFIG",
    "YOMNI_CONFIG",
    "YOMNI_TRUSTED_CORE_PLUGINS_DIR",
  ])
    delete env[key];
  for (const key of Object.keys(env).filter(
    (key) => key.toLowerCase() === "path",
  ))
    env[key] = env[key]
      .split(delimiter)
      .filter(
        (directory) =>
          !["node.exe", "node", "npm.cmd", "pnpm.cmd"].some((name) =>
            existsSync(join(directory, name)),
          ),
      )
      .join(delimiter);
  return env;
}
async function launch() {
  const started = Date.now();
  app = await electron.launch({
    executablePath: join(product, "Yomni.exe"),
    cwd: testRoot,
    env: runtimeEnvironment(),
  });
  app.process().stderr?.on("data", (data) => {
    void appendFile(join(evidence, "runtime-stderr.log"), data).catch(() => {});
    if (
      /ReferenceError|ERR_MODULE_NOT_FOUND|UnhandledPromiseRejection/.test(
        String(data),
      )
    )
      errors.push(String(data));
  });
  page = await workbenchPage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  result.steps.push(`Declared root frontend after ${Date.now() - started} ms`);
  await prepareAccount(page, auth.credentials);
  await expect(
    page.getByRole("textbox", { name: /^(Message|消息)$/, exact: true }),
  ).toBeEditable({ timeout: 30000 });
  result.steps.push(`Workspace editable after ${Date.now() - started} ms`);
  const actual = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    path: app.getAppPath(),
    data: app.getPath("userData"),
  }));
  expect(actual.packaged).toBe(true);
  expect(actual.path.startsWith(product)).toBe(true);
  expect(actual.data).toBe(join(testRoot, "profile", "runtime", "electron"));
}
async function list() {
  return nativeServiceCall(page, "pluginCatalog", "list", {});
}

function manage(method, input) {
  return nativeContributionCall(
    page,
    ["yomni.app-shell.plugin-manager"],
    "pluginManagement",
    method,
    input,
  );
}

try {
  const verified = await verifyBundledProduct(product);
  // The packaged app reads its own configuration. Point only the isolated copy at localhost.
  auth = await localAuthFixture();
  const configPath = join(product, "resources/config/default.yml");
  const config = parse(await readFile(configPath, "utf8"));
  const accounts = config.profiles.default.plugins["yomni.user-accounts"];
  accounts.config = { ...accounts.config, ...auth.config };
  await writeFile(configPath, stringify(config));
  await launch();
  const initial = await list();
  await writeFile(
    join(evidence, "plugins.json"),
    JSON.stringify(initial, null, 2),
  );
  const lockedIds = new Set(verified.lock.plugins.map((entry) => entry.id));
  // Native platform services are also catalogued. Match the actual delivered package
  // identities without mistaking those platform sources or skills for npm plugins.
  expect(
    initial.plugins
      .filter((item) => lockedIds.has(item.manifest.id))
      .map((item) => item.manifest.id)
      .sort(),
  ).toEqual([...lockedIds].sort());
  expect(initial.errors).toEqual([]);
  for (const entry of verified.lock.plugins) {
    const plugin = initial.plugins.find(
      (item) => item.manifest.id === entry.id,
    );
    expect(plugin?.manifest.version).toBe(entry.version);
    if (
      plugin?.state === "error" ||
      (plugin?.effectiveEnabled && plugin.issues.length)
    )
      errors.push(`${entry.id}: ${plugin?.error ?? plugin?.issues.join("; ")}`);
  }
  result.steps.push(
    "Default locked package identities and versions match outside checkout; enabled providers are healthy and on-demand packages remain lazy",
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
  const fixtureRoot = join(testRoot, "npm-fixture");
  await mkdir(join(fixtureRoot, "package/dist"), { recursive: true });
  await writeFile(
    join(fixtureRoot, "package/package.json"),
    JSON.stringify({
      name: "yomni-delivery-fixture",
      version: "1.0.0",
      type: "commonjs",
      exports: "./dist/index.cjs",
      yomni: {
        id,
        apiVersion: 1,
        runtime: "node",
        manifest: "./yomni-manifest.json",
      },
    }),
  );
  await writeFile(
    join(fixtureRoot, "package/yomni-manifest.json"),
    JSON.stringify({
      title: manifest.name,
      permissions: [],
      declarations: {},
    }),
  );
  await writeFile(
    join(fixtureRoot, "package/dist/index.cjs"),
    "exports.activate=()=>({});",
  );
  const fixture = join(testRoot, "delivery.tgz");
  await c({ file: fixture, gzip: true, cwd: fixtureRoot }, ["package"]);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, fixture);
  const localPlan = await manage("importPackage", {});
  expect(localPlan?.rootId).toBe(id);
  await manage("confirmInstall", {
    token: localPlan.token,
  });
  const ticket = await manage("prepareEnable", { id, enabled: true });
  await manage("setEnabled", {
    id,
    enabled: true,
    token: ticket.token,
  });
  expect(
    (await list()).plugins.find((item) => item.manifest.id === id)?.state,
  ).toBe("active");
  await app.close();
  app = undefined;
  await launch();
  // The workspace can accept input before persisted plugins finish starting.
  await expect
    .poll(
      async () =>
        (await list()).plugins.find((item) => item.manifest.id === id)?.state,
      { timeout: 15_000 },
    )
    .toBe("active");
  await manage("remove", { id });
  expect((await list()).plugins.some((item) => item.manifest.id === id)).toBe(
    false,
  );
  result.steps.push(
    "Controlled independent package installs, enables, survives restart and uninstalls",
  );
  await page.screenshot({ path: join(evidence, "desktop.png") });
  await app.close();
  app = undefined;
  const file = verified.lock.plugins
    .map((entry) =>
      join(product, "resources/plugins", entry.directory, "package.json"),
    )
    .find(existsSync);
  expect(file).toBeDefined();
  const metadata = JSON.parse(await readFile(file, "utf8"));
  metadata.yomni.id = "invalid.changed";
  await writeFile(file, JSON.stringify(metadata));
  await expect(verifyBundledProduct(product)).rejects.toThrow();
  result.steps.push(
    "Product declaration changes are rejected without dependency tree scans",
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
  await auth?.close();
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
