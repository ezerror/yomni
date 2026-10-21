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
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { c } from "tar";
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
function runtimeEnvironment() {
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
    executablePath: join(product, "Modera.exe"),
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
  page = await app.firstWindow({ timeout: 180000 });
  page.on("pageerror", (error) => errors.push(error.message));
  result.steps.push(`First window after ${Date.now() - started} ms`);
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
  result.steps.push(`Workspace editable after ${Date.now() - started} ms`);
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
  if (process.argv.includes("--prepared-cache")) {
    const started = Date.now();
    await promisify(execFile)(
      join(product, "Modera.exe"),
      ["--prepare-plugin-cache"],
      {
        cwd: testRoot,
        env: runtimeEnvironment(),
        windowsHide: true,
        timeout: 180_000,
      },
    );
    expect(existsSync(join(testRoot, "profile", "user-accounts.json"))).toBe(
      false,
    );
    result.steps.push(
      `Installer preparation finished after ${Date.now() - started} ms without creating an account`,
    );
  }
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
  const fixtureRoot = join(testRoot, "npm-fixture");
  await mkdir(join(fixtureRoot, "package/dist"), { recursive: true });
  await writeFile(
    join(fixtureRoot, "package/package.json"),
    JSON.stringify({
      name: "pal-delivery-fixture",
      version: "1.0.0",
      type: "commonjs",
      exports: "./dist/index.cjs",
      pal: {
        id,
        apiVersion: 1,
        runtime: "node",
        manifest: "./pal-manifest.json",
      },
    }),
  );
  await writeFile(
    join(fixtureRoot, "package/pal-manifest.json"),
    JSON.stringify({
      title: manifest.name,
      permissions: [],
      declarations: {},
      activationScope: "global",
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
  const localPlan = unwrap(
    await page.evaluate(() => window.modera.plugins.market.importPackage()),
  );
  expect(localPlan.rootId).toBe(id);
  unwrap(
    await page.evaluate(
      (token) => window.modera.plugins.market.confirmInstall(token),
      localPlan.token,
    ),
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
  if (process.argv.includes("--prepared-cache")) {
    await expect(promisify(execFile)(join(product, "Modera.exe"), ["--prepare-plugin-cache"], {
      cwd: testRoot, env: runtimeEnvironment(), windowsHide: true, timeout: 180_000,
    })).rejects.toMatchObject({ code: 1 });
    result.steps.push("Installer preparation rejects modified bundled bytes even with an existing cache");
  }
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
