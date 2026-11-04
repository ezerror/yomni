import { writePluginPackage } from "./fixtures/plugin-package.ts";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import { it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { inferHostRequirements } from "../../../packages/plugin-build/dist/requirements.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { x } from "tar";
import { parsePluginPackage } from "@anypal/plugin-host";
import {
  HOST_CAPABILITIES,
  HOST_CAPABILITY_RELEASES,
  minimumHostVersion,
  hostCompatibilityIssues,
  requiredHostCapabilities,
  samePluginApproval,
} from "@anypal/contracts";
const exec = promisify(execFile);
it("treats scheduled execution options as a public service DTO without legacy context capabilities", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-scheduling-dto-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          paths: {
            "@anypal/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(root, "src/index.ts"),
      'import type {ScheduledRunOptions} from "@anypal/contracts"; export function executor(options:ScheduledRunOptions){return options.executor;}',
    );
    const requirements = inferHostRequirements(root, {
      apiVersion: 1,
      id: "example.scheduling-options",
      name: "Options",
      version: "1",
      main: "dist/index.cjs",
      permissions: [],
    });
    expect(
      Object.keys(requirements).filter((key) =>
        key.startsWith("pal.context.scheduling"),
      ),
    ).toEqual([]);
  } finally {
    if (dirname(resolve(root)) !== resolve(tmpdir()))
      throw new Error("Unexpected capability test directory");
    await rm(root, { recursive: true, force: true });
  }
});
it("maps catalog and caller members to atomic capabilities and registers catalog revision, including destructuring", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-value-capabilities-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          paths: {
            "@anypal/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(root, "src/index.ts"),
      `import type {PluginCatalogApi, ServiceCallerAuthority, PluginContext} from "@anypal/contracts";
      export function inspect(catalog: PluginCatalogApi, caller: ServiceCallerAuthority, context: PluginContext) {
        catalog.list(); catalog.changes(); void catalog.revision; const { revision } = catalog;
        const { pluginId, grantedPermissions, manifest, signal, available, permissionBudget, readOnly } = caller;
        available(); context.withCallPolicy?.({permissionBudget: [], readOnly: true}, () => pluginId);
        return { grantedPermissions, manifest, signal, permissionBudget, readOnly, revision };
      }`,
    );
    const required = inferHostRequirements(root, {
      apiVersion: 1,
      id: "example.values",
      name: "Values",
      version: "1",
      main: "dist/index.cjs",
      permissions: [],
    });
    expect(required).toMatchObject({
      "pal.context.catalog": 1,
      "pal.context.catalog.revision": 1,
      "pal.services.callerAuthority": 1,
      "pal.context.withCallPolicy": 1,
    });
    expect(
      Object.keys(required).filter(
        (name) =>
          name.startsWith("pal.services.callerAuthority.") ||
          name.startsWith("pal.context.catalog."),
      ),
    ).toEqual(["pal.context.catalog.revision"]);
    const olderHost = { ...HOST_CAPABILITIES };
    delete olderHost["pal.context.catalog.revision"];
    expect(
      hostCompatibilityIssues({ requiresHost: required }, olderHost),
    ).toContain("Unsupported host capability: pal.context.catalog.revision@1");
  } finally {
    if (dirname(resolve(root)) !== resolve(tmpdir()))
      throw new Error("Unexpected capability fixture cleanup path");
    await rm(root, { recursive: true, force: true });
  }
});
it("infers the host workbench contract from published props without inventing member capabilities", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-workbench-requirements-"));
  try {
    await mkdir(join(root, "ui"));
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          paths: {
            "@anypal/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(root, "ui/workbench.ts"),
      'import type { PluginHostWorkbenchProps } from "@anypal/contracts"; export function render(props: PluginHostWorkbenchProps) { void props.api.ready(); return props.snapshot; }',
    );
    const result = inferHostRequirements(root, {
      apiVersion: 1,
      id: "example.board",
      name: "Board",
      version: "1.0.0",
      main: "dist/index.cjs",
      permissions: [],
    });
    expect(result["pal.ui.workbench.hostRenderer"]).toBe(1);
    expect(result).not.toHaveProperty("pal.ui.workbench.hostRenderer.api");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("infers declared file and interaction capabilities without a legacy permissions array", () => {
  const manifest = {
    apiVersion: 1,
    id: "pal.file-manager",
    version: "0.3.3",
    name: "File Manager",
    main: "dist/index.cjs",
    declarations: {
      consumes: {
        commands: [
          { id: "pal.dialog.confirm", reason: "confirm" },
          { id: "pal.fs.read", reason: "read" },
        ],
      },
    },
  };
  const required = requiredHostCapabilities(manifest);
  expect(required).toMatchObject({
    "pal.dialog.confirm": 1,
    "pal.plugin.declarations": 1,
    "pal.plugin.files.commands": 1,
  });
  expect(minimumHostVersion(required)).toBe("0.1.0");
  expect(samePluginApproval(manifest, { ...manifest })).toBe(true);
});
it("gates shared slots, history writes and same-origin service routes", () => {
  const manifest = {
    apiVersion: 1,
    id: "example.routes",
    name: "Routes",
    version: "1.0.0",
    main: "dist/index.cjs",
    extensions: [
      "pal.conversation.composer.dock",
      "pal.sidebar.footer.action",
      "pal.settings.general.item",
    ],
    permissions: ["pal.history.write"],
    frontends: { main: { root: "dist/ui", entry: "index.html" } },
    consumes: { state: { contract: "example.state", apiVersion: 1 } },
    httpRoutes: [
      {
        frontend: "main",
        path: "state",
        method: "GET",
        service: "state",
        operation: "get",
      },
    ],
  };
  expect(requiredHostCapabilities(manifest)).toMatchObject({
    "pal.extension.conversation.composer.dock": 1,
    "pal.extension.sidebar.footer.action": 1,
    "pal.extension.settings.general.item": 1,
    "pal.permission.history.write": 1,
    "pal.frontend.services": 1,
    "pal.frontend.httpRoutes": 1,
  });
  expect(hostCompatibilityIssues(manifest)).toEqual([]);
  expect(samePluginApproval(manifest, { ...manifest, httpRoutes: [] })).toBe(
    false,
  );
});
it("requires the interactive media overlay revision for plugins that use it", () => {
  const manifest = {
    apiVersion: 1,
    id: "example.media",
    name: "Media",
    version: "1.0.0",
    main: "dist/index.cjs",
    extensions: ["pal.window.overlay"],
    requiresHost: { "pal.extension.window.overlay": 2 },
  };
  expect(
    requiredHostCapabilities(manifest)["pal.extension.window.overlay"],
  ).toBe(2);
  expect(
    hostCompatibilityIssues(manifest, {
      "pal.plugin.api": 1,
      "pal.extension.window.overlay": 1,
    }),
  ).toContain("Unsupported host capability: pal.extension.window.overlay@2");
});
it("infers specific domain API members through explicit entry aliases without hand-written release metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-requirements-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          paths: {
            "@anypal/contracts/*": [resolve("../../packages/contracts/src/*")],
            "@anypal/plugin-sdk/*": [
              resolve("../../packages/plugin-sdk/src/*"),
            ],
            "@anypal/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(root, "src/index.ts"),
      `import { BackgroundModelsClient } from "@anypal/plugin-sdk/background-models"; import type { AgentPluginContext } from "@anypal/plugin-sdk/agent"; import type { DesktopPluginCapabilities } from "@anypal/plugin-sdk/desktop"; export function activate(context: AgentPluginContext & DesktopPluginCapabilities) { const pal = context.public?.({} as never); void pal?.toast.show({text:"ok"}); void pal?.tasks.list(); const api = context.localData; void api?.getSecret("key"); const settings = context.config; void settings?.read(); const models = new BackgroundModelsClient({ catalog: context.services?.backgroundCatalog, inference: context.services?.backgroundInference }); void models?.embed("model", ["text"]); void models?.listTextModels(); void models?.complete({modelId:"model",prompt:"Synthetic"}); }`,
    );
    const result = inferHostRequirements(root, {
      apiVersion: 1,
      id: "example.fixture",
      version: "20.0.0",
      name: "Fixture",
      main: "dist/index.cjs",
      permissions: ["pal.network.fetch"],
      extensions: ["pal.ui.panel"],
    });
    expect(result).toMatchObject({
      "pal.context.services": 1,
      "pal.context.localData": 1,
      "pal.extension.ui.panel": 1,
      "pal.context.public": 1,
      "pal.toast.show": 1,
      "pal.tasks.list": 1,
      "pal.permission.network.fetch": 1,
      "pal.context.localData.getSecret": 1,
      "pal.context.config.read": 1,
    });
    expect(result["pal.context.notifications.show"]).toBeUndefined();
    expect(result["pal.context.models"]).toBeUndefined();
    expect(
      hostCompatibilityIssues({
        apiVersion: 1,
        requiresHost: { "pal.context.models": 1 },
      }),
    ).toContain("Unsupported host capability: pal.context.models@1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("registers public capability revisions without claiming an unpublished host release", () => {
  const publicCapabilities = Object.keys(HOST_CAPABILITIES).filter(
    (key) =>
      key.startsWith("pal.") ||
      key === "pal.plugin.declarations" ||
      key === "pal.context.public" ||
      key === "pal.context.notification" ||
      /^frontend\.(toast|message|dialog|picker|tasks|notification)$/.test(key),
  );
  for (const key of publicCapabilities) {
    expect(HOST_CAPABILITY_RELEASES[key]?.[1], key).toBeNull();
    expect(minimumHostVersion({ [key]: 1 })).toBe("0.1.0");
    expect(() =>
      minimumHostVersion({ [key]: HOST_CAPABILITIES[key] + 1 }),
    ).toThrow("Unregistered host capability revision");
  }
  expect(() => minimumHostVersion({ "unknown.capability": 1 })).toThrow(
    "Unregistered host capability revision",
  );
});

it("packs inferred public APIs and retains capability gates in the actual package", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-public-pack-"));
  try {
    await mkdir(join(root, "src"));
    const manifest = {
      apiVersion: 1,
      id: "example.public-fixture",
      name: "Public fixture",
      version: "1.0.0",
      main: "dist/index.cjs",
      permissions: ["pal.notifications.show"],
      declarations: {
        consumes: {
          commands: [
            { id: "pal.toast.show", reason: "Public interaction test" },
            {
              id: "pal.host.interaction.close",
              reason: "Public interaction test",
            },
            {
              id: "pal.host.interaction.list",
              reason: "Public interaction test",
            },
            {
              id: "pal.host.interaction.respond",
              reason: "Public interaction test",
            },
            {
              id: "pal.host.interaction.action",
              reason: "Public interaction test",
            },
            { id: "pal.message.show", reason: "Public interaction test" },
            { id: "pal.message.update", reason: "Public interaction test" },
            { id: "pal.dialog.alert", reason: "Public interaction test" },
            { id: "pal.dialog.confirm", reason: "Public interaction test" },
            { id: "pal.dialog.prompt", reason: "Public interaction test" },
            { id: "pal.picker.directory", reason: "Public interaction test" },
            { id: "pal.picker.files", reason: "Public interaction test" },
            { id: "pal.tasks.submit", reason: "Public interaction test" },
            { id: "pal.tasks.list", reason: "Public interaction test" },
            { id: "pal.tasks.snapshot", reason: "Public interaction test" },
            { id: "pal.tasks.cancel", reason: "Public interaction test" },
            { id: "pal.tasks.result", reason: "Public interaction test" },
          ],
        },
      },
    };
    await writePluginPackage(root, manifest);
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          paths: {
            "@anypal/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    // Only a disposable fixture; no installed plugin or locked artifact is changed.
    await writeFile(
      join(root, "src/index.ts"),
      `
      import type { PluginContext, PublicCapabilitiesApi } from "@anypal/contracts";
      export function activate(context: PluginContext) { void context.public; return {}; }
      export async function exercise(pal: PublicCapabilitiesApi) {
        await pal.toast.show({ text: "Done" });
        await pal.message.show({ text: "Working" });
        await pal.dialog.alert({ title: "Alert" });
        await pal.dialog.confirm({ title: "Confirm" });
        await pal.dialog.prompt({ title: "Name" });
        await pal.picker.directory(); await pal.picker.files();
        await pal.tasks.submit({ title: "Work", command: "example.worker.run", input: {} });
        await pal.tasks.list(); await pal.tasks.get("id");
      }
    `,
    );
    await buildPlugin(root);
    const output = join(root, "output");
    await exec(process.execPath, [
      resolve("../../packages/plugin-build/dist/package.mjs"),
      "pack",
      root,
      "--out",
      output,
    ]);
    const { readdir } = await import("node:fs/promises");
    const archive = (await readdir(output)).find((file) =>
      file.endsWith(".tgz"),
    );
    const extracted = join(root, "extracted");
    await mkdir(extracted);
    await x({ file: join(output, archive), cwd: extracted });
    const declaration = JSON.parse(
      await readFile(join(extracted, "package/pal-manifest.json"), "utf8"),
    );
    const pkg = JSON.parse(
      await readFile(join(extracted, "package/package.json"), "utf8"),
    );
    const packed = parsePluginPackage(pkg, declaration).manifest;
    expect(
      await readFile(join(extracted, "package/dist/index.cjs"), "utf8"),
    ).toContain("activate");
    expect(packed.requiresHost).toMatchObject({
      "pal.context.public": 1,
      "pal.toast.show": 1,
      "pal.message.show": 1,
      "pal.dialog.alert": 1,
      "pal.dialog.confirm": 1,
      "pal.dialog.prompt": 1,
      "pal.picker.directory": 1,
      "pal.picker.files": 1,
      "pal.tasks.submit": 1,
      "pal.tasks.list": 1,
      "pal.tasks.snapshot": 1,
      "pal.tasks.cancel": 1,
      "pal.tasks.result": 1,
    });
    expect(hostCompatibilityIssues(packed)).toEqual([]);
    const oldHost = Object.fromEntries(
      Object.entries(HOST_CAPABILITIES).filter(
        ([key]) => !key.startsWith("pal.") && key !== "pal.context.public",
      ),
    );
    expect(hostCompatibilityIssues(packed, oldHost)).toContain(
      "Unsupported host capability: pal.tasks.submit@1",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("requires the physical annotation capture protocol for the browser owner", async () => {
  const manifest = JSON.parse(
    await readFile(resolve("../../plugins/browser/pal-manifest.json"), "utf8"),
  );
  expect(hostCompatibilityIssues(manifest)).toEqual([]);
  expect(
    hostCompatibilityIssues(manifest, {
      ...HOST_CAPABILITIES,
      "pal.frontend.webPreview.annotations": 2,
    }),
  ).toContain(
    "Unsupported host capability: pal.frontend.webPreview.annotations@3",
  );
});
