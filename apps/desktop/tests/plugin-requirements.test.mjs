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
import { parsePluginPackage } from "@yomni/plugin-host";
import {
  HOST_CAPABILITIES,
  HOST_CAPABILITY_RELEASES,
  minimumHostVersion,
  hostCompatibilityIssues,
  requiredHostCapabilities,
  samePluginApproval,
} from "@yomni/contracts";
const exec = promisify(execFile);
it("treats scheduled execution options as a public service DTO without legacy context capabilities", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-scheduling-dto-"));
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
            "@yomni/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(root, "src/index.ts"),
      'import type {ScheduledRunOptions} from "@yomni/contracts"; export function executor(options:ScheduledRunOptions){return options.executor;}',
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
        key.startsWith("yomni.context.scheduling"),
      ),
    ).toEqual([]);
  } finally {
    if (dirname(resolve(root)) !== resolve(tmpdir()))
      throw new Error("Unexpected capability test directory");
    await rm(root, { recursive: true, force: true });
  }
});
it("maps catalog and caller members to atomic capabilities and registers catalog revision, including destructuring", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-value-capabilities-"));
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
            "@yomni/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(root, "src/index.ts"),
      `import type {PluginCatalogApi, ServiceCallerAuthority, PluginContext} from "@yomni/contracts";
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
      "yomni.context.catalog": 1,
      "yomni.context.catalog.revision": 1,
      "yomni.services.callerAuthority": 1,
      "yomni.context.withCallPolicy": 1,
    });
    expect(
      Object.keys(required).filter(
        (name) =>
          name.startsWith("yomni.services.callerAuthority.") ||
          name.startsWith("yomni.context.catalog."),
      ),
    ).toEqual(["yomni.context.catalog.revision"]);
    const olderHost = { ...HOST_CAPABILITIES };
    delete olderHost["yomni.context.catalog.revision"];
    expect(
      hostCompatibilityIssues({ requiresHost: required }, olderHost),
    ).toContain("Unsupported host capability: yomni.context.catalog.revision@1");
  } finally {
    if (dirname(resolve(root)) !== resolve(tmpdir()))
      throw new Error("Unexpected capability fixture cleanup path");
    await rm(root, { recursive: true, force: true });
  }
});
it("infers the host workbench contract from published props without inventing member capabilities", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-workbench-requirements-"));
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
            "@yomni/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(root, "ui/workbench.ts"),
      'import type { PluginHostWorkbenchProps } from "@yomni/contracts"; export function render(props: PluginHostWorkbenchProps) { void props.api.ready(); return props.snapshot; }',
    );
    const result = inferHostRequirements(root, {
      apiVersion: 1,
      id: "example.board",
      name: "Board",
      version: "1.0.0",
      main: "dist/index.cjs",
      permissions: [],
    });
    expect(result["yomni.ui.workbench.hostRenderer"]).toBe(1);
    expect(result).not.toHaveProperty("yomni.ui.workbench.hostRenderer.api");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("infers declared file and interaction capabilities without a legacy permissions array", () => {
  const manifest = {
    apiVersion: 1,
    id: "yomni.file-manager",
    version: "0.3.3",
    name: "File Manager",
    main: "dist/index.cjs",
    declarations: {
      consumes: {
        commands: [
          { id: "yomni.dialog.confirm", reason: "confirm" },
          { id: "yomni.fs.read", reason: "read" },
        ],
      },
    },
  };
  const required = requiredHostCapabilities(manifest);
  expect(required).toMatchObject({
    "yomni.dialog.confirm": 1,
    "yomni.plugin.declarations": 1,
    "yomni.plugin.files.commands": 1,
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
      "yomni.conversation.composer.dock",
      "yomni.sidebar.footer.action",
      "yomni.settings.general.item",
    ],
    permissions: ["yomni.history.write"],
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
    "yomni.extension.conversation.composer.dock": 1,
    "yomni.extension.sidebar.footer.action": 1,
    "yomni.extension.settings.general.item": 1,
    "yomni.permission.history.write": 1,
    "yomni.frontend.services": 1,
    "yomni.frontend.httpRoutes": 1,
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
    extensions: ["yomni.window.overlay"],
    requiresHost: { "yomni.extension.window.overlay": 2 },
  };
  expect(
    requiredHostCapabilities(manifest)["yomni.extension.window.overlay"],
  ).toBe(2);
  expect(
    hostCompatibilityIssues(manifest, {
      "yomni.plugin.api": 1,
      "yomni.extension.window.overlay": 1,
    }),
  ).toContain("Unsupported host capability: yomni.extension.window.overlay@2");
});
it("infers specific domain API members through explicit entry aliases without hand-written release metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-requirements-"));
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
            "@yomni/contracts/*": [resolve("../../packages/contracts/src/*")],
            "@yomni/plugin-sdk/*": [resolve("../../packages/plugin-sdk/src/*")],
            "@yomni/contracts": [
              resolve("../../packages/contracts/src/index.ts"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(root, "src/index.ts"),
      `import { BackgroundModelsClient } from "@yomni/plugin-sdk/background-models"; import type { AgentPluginContext } from "@yomni/plugin-sdk/agent"; import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop"; export function activate(context: AgentPluginContext & DesktopPluginCapabilities) { const yomni = context.public?.({} as never); void yomni?.toast.show({text:"ok"}); void yomni?.tasks.list(); const api = context.localData; void api?.getSecret("key"); const settings = context.config; void settings?.read(); const models = new BackgroundModelsClient({ catalog: context.services?.backgroundCatalog, inference: context.services?.backgroundInference }); void models?.embed("model", ["text"]); void models?.listTextModels(); void models?.complete({modelId:"model",prompt:"Synthetic"}); }`,
    );
    const result = inferHostRequirements(root, {
      apiVersion: 1,
      id: "example.fixture",
      version: "20.0.0",
      name: "Fixture",
      main: "dist/index.cjs",
      permissions: ["yomni.network.fetch"],
      extensions: ["yomni.ui.panel"],
    });
    expect(result).toMatchObject({
      "yomni.context.services": 1,
      "yomni.context.localData": 1,
      "yomni.extension.ui.panel": 1,
      "yomni.context.public": 1,
      "yomni.toast.show": 1,
      "yomni.tasks.list": 1,
      "yomni.permission.network.fetch": 1,
      "yomni.context.localData.getSecret": 1,
      "yomni.context.config.read": 1,
    });
    expect(result["yomni.context.notifications.show"]).toBeUndefined();
    expect(result["yomni.context.models"]).toBeUndefined();
    expect(
      hostCompatibilityIssues({
        apiVersion: 1,
        requiresHost: { "yomni.context.models": 1 },
      }),
    ).toContain("Unsupported host capability: yomni.context.models@1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("registers public capability revisions without claiming an unpublished host release", () => {
  const publicCapabilities = Object.keys(HOST_CAPABILITIES).filter(
    (key) =>
      key.startsWith("yomni.") ||
      key === "yomni.plugin.declarations" ||
      key === "yomni.context.public" ||
      key === "yomni.context.notification" ||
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
  const root = await mkdtemp(join(tmpdir(), "yomni-public-pack-"));
  try {
    await mkdir(join(root, "src"));
    const manifest = {
      apiVersion: 1,
      id: "example.public-fixture",
      name: "Public fixture",
      version: "1.0.0",
      main: "dist/index.cjs",
      permissions: ["yomni.notifications.show"],
      declarations: {
        consumes: {
          commands: [
            { id: "yomni.toast.show", reason: "Public interaction test" },
            {
              id: "yomni.host.interaction.close",
              reason: "Public interaction test",
            },
            {
              id: "yomni.host.interaction.list",
              reason: "Public interaction test",
            },
            {
              id: "yomni.host.interaction.respond",
              reason: "Public interaction test",
            },
            {
              id: "yomni.host.interaction.action",
              reason: "Public interaction test",
            },
            { id: "yomni.message.show", reason: "Public interaction test" },
            { id: "yomni.message.update", reason: "Public interaction test" },
            { id: "yomni.dialog.alert", reason: "Public interaction test" },
            { id: "yomni.dialog.confirm", reason: "Public interaction test" },
            { id: "yomni.dialog.prompt", reason: "Public interaction test" },
            { id: "yomni.picker.directory", reason: "Public interaction test" },
            { id: "yomni.picker.files", reason: "Public interaction test" },
            { id: "yomni.tasks.submit", reason: "Public interaction test" },
            { id: "yomni.tasks.list", reason: "Public interaction test" },
            { id: "yomni.tasks.snapshot", reason: "Public interaction test" },
            { id: "yomni.tasks.cancel", reason: "Public interaction test" },
            { id: "yomni.tasks.result", reason: "Public interaction test" },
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
            "@yomni/contracts": [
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
      import type { PluginContext, PublicCapabilitiesApi } from "@yomni/contracts";
      export function activate(context: PluginContext) { void context.public; return {}; }
      export async function exercise(yomni: PublicCapabilitiesApi) {
        await yomni.toast.show({ text: "Done" });
        await yomni.message.show({ text: "Working" });
        await yomni.dialog.alert({ title: "Alert" });
        await yomni.dialog.confirm({ title: "Confirm" });
        await yomni.dialog.prompt({ title: "Name" });
        await yomni.picker.directory(); await yomni.picker.files();
        await yomni.tasks.submit({ title: "Work", command: "example.worker.run", input: {} });
        await yomni.tasks.list(); await yomni.tasks.get("id");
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
      await readFile(join(extracted, "package/yomni-manifest.json"), "utf8"),
    );
    const pkg = JSON.parse(
      await readFile(join(extracted, "package/package.json"), "utf8"),
    );
    const packed = parsePluginPackage(pkg, declaration).manifest;
    expect(
      await readFile(join(extracted, "package/dist/index.cjs"), "utf8"),
    ).toContain("activate");
    expect(packed.requiresHost).toMatchObject({
      "yomni.context.public": 1,
      "yomni.toast.show": 1,
      "yomni.message.show": 1,
      "yomni.dialog.alert": 1,
      "yomni.dialog.confirm": 1,
      "yomni.dialog.prompt": 1,
      "yomni.picker.directory": 1,
      "yomni.picker.files": 1,
      "yomni.tasks.submit": 1,
      "yomni.tasks.list": 1,
      "yomni.tasks.snapshot": 1,
      "yomni.tasks.cancel": 1,
      "yomni.tasks.result": 1,
    });
    expect(hostCompatibilityIssues(packed)).toEqual([]);
    const oldHost = Object.fromEntries(
      Object.entries(HOST_CAPABILITIES).filter(
        ([key]) => !key.startsWith("yomni.") && key !== "yomni.context.public",
      ),
    );
    expect(hostCompatibilityIssues(packed, oldHost)).toContain(
      "Unsupported host capability: yomni.tasks.submit@1",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("requires the physical annotation capture protocol for the browser owner", async () => {
  const manifest = JSON.parse(
    await readFile(resolve("../../plugins/browser/yomni-manifest.json"), "utf8"),
  );
  expect(hostCompatibilityIssues(manifest)).toEqual([]);
  expect(
    hostCompatibilityIssues(manifest, {
      ...HOST_CAPABILITIES,
      "yomni.frontend.webPreview.annotations": 2,
    }),
  ).toContain(
    "Unsupported host capability: yomni.frontend.webPreview.annotations@3",
  );
});
