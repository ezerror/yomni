import { _electron as electron, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `plugin-connections-${Date.now()}`,
);
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
const lock = await readFile(join(desktop, "plugin-packages/lock.json"));
await writeFile(join(artifacts, "plugin-lock.json"), lock);
const resolvedPluginsRoot =
  (process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS) ||
  execFileSync(
    process.execPath,
    [join(desktop, "../../tools/bundled-plugins.mjs"), "verify"],
    { cwd: desktop, encoding: "utf8", windowsHide: true },
  ).trim();
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  YOMNI_DEFAULT_CONFIG: join(desktop, "config/default.yml"),
  YOMNI_PLUGINS_DIR: resolvedPluginsRoot,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: resolvedPluginsRoot,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const result = {
  artifacts,
  profile: data,
  resolvedPluginsRoot,
  pluginLockSha256: createHash("sha256").update(lock).digest("hex"),
  snapshots: [],
  probes: [],
  pageErrors: [],
  passed: false,
};
const logs = [];
let app, page;

function compatibleProviders(snapshot, consumer, requirement) {
  return snapshot.plugins.flatMap((provider) =>
    provider.enabled &&
    (provider.manifest.id !== consumer.manifest.id || requirement.optional)
      ? Object.entries(provider.manifest.provides ?? {})
          .filter(
            ([, offer]) =>
              offer.contract === requirement.contract &&
              offer.apiVersion === requirement.apiVersion &&
              (offer.transport ?? "clone") ===
                (requirement.transport ?? "clone"),
          )
          .map(([service]) => ({ provider: provider.manifest.id, service }))
      : [],
  );
}

async function snapshot(name) {
  const value = await nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "pluginCatalog",
    "list",
  );
  await writeFile(
    join(artifacts, `${name}.json`),
    JSON.stringify(value, null, 2),
  );
  const connections = value.plugins.flatMap((plugin) =>
    (plugin.serviceConnections ?? []).map((connection) => ({
      owner: plugin.manifest.id,
      enabled: plugin.enabled,
      ...connection,
    })),
  );
  const summary = {
    name,
    plugins: value.plugins.length,
    declarations: value.plugins.reduce(
      (count, plugin) =>
        count + Object.keys(plugin.manifest.consumes ?? {}).length,
      0,
    ),
    connections: connections.length,
    states: connections.reduce((counts, connection) => {
      counts[connection.state] = (counts[connection.state] ?? 0) + 1;
      return counts;
    }, {}),
    disconnected: connections.filter(
      (connection) => connection.state !== "connected",
    ),
  };
  result.snapshots.push(summary);
  expect(value.plugins.length).toBeGreaterThan(0);
  expect(value.errors).toEqual([]);
  expect(
    value.plugins.filter((plugin) => plugin.state === "error" || plugin.error),
  ).toEqual([]);
  expect(
    value.configurationDiagnostics?.filter(
      (diagnostic) => diagnostic.severity === "error",
    ) ?? [],
  ).toEqual([]);
  for (const plugin of value.plugins) {
    const declared = Object.entries(plugin.manifest.consumes ?? {});
    for (const [alias, requirement] of declared) {
      const actual =
        plugin.serviceConnections?.filter(
          (connection) => connection.alias === alias,
        ) ?? [];
      expect(
        actual.length,
        `${plugin.manifest.id}.${alias} is represented`,
      ).toBeGreaterThan(0);
      for (const connection of actual) {
        expect(connection.requirement).toEqual(requirement);
        if (!plugin.enabled) continue;
        const label = `${plugin.manifest.id}.${alias}: ${connection.state}`;
        if (["connected", "provider-deferred"].includes(connection.state)) {
          expect(connection.restartRequired, label).toBe(false);
          continue;
        }
        expect(requirement.optional, label).toBe(true);
        expect(["binding-ambiguous", "provider-missing"], label).toContain(
          connection.state,
        );
        if (connection.state === "binding-ambiguous") {
          expect(requirement.autoBind, label).toBe(true);
          expect(connection.binding, label).toBeUndefined();
          expect(
            compatibleProviders(value, plugin, requirement).length,
            label,
          ).toBeGreaterThan(1);
        } else {
          expect(
            value.plugins
              .flatMap((provider) =>
                Object.values(provider.manifest.provides ?? {}),
              )
              .some((offer) => offer.contract === requirement.contract),
            label,
          ).toBe(false);
        }
      }
    }
  }
  return value;
}

// Select a declared contributor by ID; all calls retain the real nested owner.
async function contributorCall(positions, alias, method, input = {}) {
  return page.evaluate(
    async ({ positions, alias, method, input }) => {
      const callRoot = (request) =>
        globalThis.yomniPlatform.ui.slotCall({
          slot: positions[0].slot,
          locale: "en",
          request,
        });
      let call = callRoot,
        rootMount;
      try {
        for (const position of positions) {
          const opened = await call({
            operation: "mount",
            slot: position.slot,
            context: {},
          });
          rootMount ??= opened.id;
          const contribution = opened.snapshot.contributions.find(
            (item) => item.id === position.id,
          );
          if (!contribution)
            throw new Error(
              `Missing contribution: ${position.id} in ${position.slot}`,
            );
          const parentCall = call;
          const { id: mount } = opened;
          const { handle } = contribution;
          call = (request) =>
            parentCall({ operation: "nested", mount, handle, request });
          if (position === positions.at(-1))
            return {
              owner: contribution.owner,
              value: await parentCall({
                operation: "service",
                mount,
                handle,
                request: { operation: "call", alias, method, input },
              }),
            };
        }
      } finally {
        if (rootMount)
          await callRoot({ operation: "dispose", mount: rootMount });
      }
    },
    { positions, alias, method, input },
  );
}

const settings = (id) => [
  { slot: "yomni.app-shell.settings", id: "yomni.settings.page" },
  { slot: "yomni.settings.sections", id },
];

async function probe(name, positions, owner, alias, method, check, input = {}) {
  const started = Date.now();
  const response = await contributorCall(positions, alias, method, input);
  expect(response.owner).toBe(owner);
  check(response.value);
  result.probes.push({
    name,
    owner,
    alias,
    method,
    elapsedMs: Date.now() - started,
    value: response.value,
  });
}

try {
  app = await electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
    timeout: 60000,
  });
  result.runtime = await app.evaluate(() => ({
    electron: process.versions.electron,
    node: process.versions.node,
    modules: process.versions.modules,
    napi: process.versions.napi,
    chrome: process.versions.chrome,
    v8: process.versions.v8,
  }));
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  page = await workbenchPage(app);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  await prepareAccount(page);
  await expect(page.locator(".composer textarea")).toBeEditable({
    timeout: 30000,
  });
  await snapshot("before-probes");
  const array = (value) => expect(Array.isArray(value)).toBe(true);
  const object = (value) => expect(value).toEqual(expect.any(Object));
  const modelSettings = settings("yomni.models.settings");
  await probe(
    "Model profiles",
    modelSettings,
    "yomni.models",
    "profiles",
    "list",
    array,
  );
  await probe(
    "CLI connections",
    modelSettings,
    "yomni.models",
    "connections",
    "list",
    array,
  );
  await probe(
    "CLI adapters",
    modelSettings,
    "yomni.models",
    "connections",
    "adapters",
    (value) => {
      array(value);
      expect(value.length).toBeGreaterThan(0);
    },
  );
  await probe(
    "Provider account catalog",
    modelSettings,
    "yomni.models",
    "accounts",
    "list",
    (value) => {
      array(value);
      expect(value.length).toBeGreaterThan(0);
    },
  );
  await probe(
    "Project catalog",
    [
      {
        slot: "yomni.app-shell.workspace",
        id: "yomni.app-conversations.application",
      },
      {
        slot: "yomni.app-conversations.project-selector",
        id: "yomni.app-projects.selector",
      },
    ],
    "yomni.app-projects",
    "projects",
    "snapshot",
    (value) => array(value.snapshot.items),
  );
  await probe(
    "Network settings",
    settings("yomni.network-proxy.settings"),
    "yomni.network-proxy",
    "networkQuery",
    "snapshot",
    object,
  );
  await probe(
    "Notification catalog",
    settings("yomni.notifications.settings"),
    "yomni.notifications",
    "notificationsQuery",
    "snapshot",
    object,
  );
  await probe(
    "Connector catalog",
    settings("yomni.connectors.settings"),
    "yomni.connectors",
    "connectors",
    "list",
    array,
    { scope: { projectId: null } },
  );
  await probe(
    "Storage usage",
    settings("yomni.storage-usage.settings"),
    "yomni.storage-usage",
    "storageUsage",
    "read",
    object,
  );
  await snapshot("after-probes");
  await page.screenshot({ path: join(artifacts, "workspace.png") });
  expect(result.pageErrors).toEqual([]);
  result.passed = true;
} catch (error) {
  result.failure = error.stack;
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
} finally {
  if (app && app.process().exitCode === null) {
    try {
      const started = Date.now();
      const closed = app.waitForEvent("close", { timeout: 20000 });
      void nativeContributionCall(
        page,
        ["yomni.app-shell.workspace"],
        "application",
        "quit",
      ).catch(() => {});
      await closed;
      result.shutdown = { graceful: true, elapsedMs: Date.now() - started };
    } catch (error) {
      result.passed = false;
      result.shutdown = { graceful: false, failure: error.stack };
      await app.close().catch(() => {});
    }
  }
  if (result.pageErrors.length) result.passed = false;
  result.handlerErrors = logs
    .join("")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("Error occurred in handler for "));
  if (result.handlerErrors.length) {
    result.passed = false;
    result.failure ??=
      "Electron IPC handlers rejected during normal page teardown";
  }
  await writeFile(join(artifacts, "host.log"), logs.join(""));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  if (!result.passed) process.exitCode = 1;
  console.log(
    JSON.stringify({
      artifacts,
      passed: result.passed,
      snapshots: result.snapshots.map(
        ({ disconnected, ...summary }) => summary,
      ),
      probes: result.probes.length,
      handlerErrors: result.handlerErrors,
      shutdown: result.shutdown,
      failure: result.failure,
    }),
  );
}
