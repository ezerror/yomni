import { registerHostCommandStubs } from "./host-command-stubs";
import { registerFileNavigation } from "../apps/desktop/src/main/plugins/navigation/file-navigation-service";
import { expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  FILE_COMMAND_DEFINITIONS,
  PROCESS_COMMAND_DEFINITIONS,
  type PluginModule,
} from "@modera/contracts";
import {
  AgentPluginRuntime,
  ToolRegistry,
} from "../packages/agent-host/src/index";
import { parsePluginManifest } from "../packages/plugin-host/src/manifest";
import { registerClipboardCommands } from "../apps/desktop/src/main/plugins/clipboard/clipboard-command-service";
import { unpackBundledPlugins } from "../apps/desktop/src/main/plugins/bundled-plugin-packages";

it("activates the shipped review panel with every callable command permission and dispatches clipboard writes", async () => {
  const packages = fileURLToPath(
    new URL("../plugin-packages/", import.meta.url),
  );
  const unpacked = await unpackBundledPlugins(
    packages,
    join(packages, "../../artifacts/bundled-plugins"),
    "0.1.2",
    ["pal.git"],
  );
  const directory = join(unpacked, "git");
  const manifest = parsePluginManifest(
    JSON.parse(await readFile(join(directory, "plugin.json"), "utf8")),
  );
  const plugin = createRequire(import.meta.url)(
    join(directory, manifest.main!),
  ) as PluginModule;
  const root = await mkdtemp(join(tmpdir(), "pal-git-register-"));
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => root,
  );
  let copied: string | undefined;
  registerClipboardCommands(runtime, (text) => {
    copied = text;
  });
  registerFileNavigation(runtime);
  registerHostCommandStubs(runtime.commands, new AbortController().signal);
  runtime.providers.configure({
    get: () => undefined,
    set: async () => {},
    changed() {},
    choose: async (_capability, providers) => ({
      id: providers[0]!.id,
      remember: false,
    }),
    approve: async (call) => ({
      signal: call.context.signal,
      active: call.active,
      release() {},
    }),
  });
  runtime.add({
    manifest,
    load: async () => plugin,
    readFrontend: async () => ({
      body: new Uint8Array(),
      mime: "text/javascript",
    }),
  });
  try {
    await runtime.reconcile(new Set([manifest.id]));
    expect(runtime.available(manifest.id, "p")).toBe(true);
    const panel = runtime.ui
      .list("p")
      .find((item) => item.id === "pal.git.panel");
    expect(panel).toBeDefined();
    expect(panel?.commands).toContain("pal.clipboard.write");
    expect(panel?.commands).toContain("pal.files.open");
    const context = {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    await runtime.commands.executeBound(
      manifest.id,
      "pal.clipboard.write",
      { text: "exact copied patch" },
      context,
      { id: "pal.git.panel", sessionId: "s", locale: "en" },
      panel!.commands!,
    );
    expect(copied).toBe("exact copied patch");
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("activates the shipped file manager as an explicit provider and routes the host command to its own panel", async () => {
  const packages = fileURLToPath(
    new URL("../plugin-packages/", import.meta.url),
  );
  const unpacked = await unpackBundledPlugins(
    packages,
    join(packages, "../../artifacts/bundled-plugins"),
    "0.1.2",
    ["pal.file-manager"],
  );
  const directory = join(unpacked, "file-manager");
  const manifest = parsePluginManifest(
    JSON.parse(await readFile(join(directory, "plugin.json"), "utf8")),
  );
  const plugin = createRequire(import.meta.url)(
    join(directory, manifest.main!),
  ) as PluginModule;
  const root = await mkdtemp(join(tmpdir(), "pal-file-provider-"));
  const opened: { id: string; resource: string | undefined }[] = [];
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => root,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => ({
      close: async () => {},
      open: async (id, resource) => {
        opened.push({ id, resource });
      },
    }),
  );
  registerFileNavigation(runtime);
  registerHostCommandStubs(runtime.commands, new AbortController().signal);
  runtime.providers.configure({
    get: () => undefined,
    set: async () => {},
    changed() {},
    choose: async (_capability, providers) => ({
      id: providers[0]!.id,
      remember: false,
    }),
    approve: async (call) => ({
      signal: call.context.signal,
      active: call.active,
      release() {},
    }),
  });
  runtime.add({
    manifest,
    load: async () => plugin,
    readFrontend: async () => ({
      body: new Uint8Array(),
      mime: "text/javascript",
    }),
  });
  try {
    await runtime.reconcile(new Set([manifest.id]));
    expect(runtime.available(manifest.id, "p")).toBe(true);
    const context = {
      projectId: "p",
      sessionId: "s",
      runId: "ui",
      workspacePath: root,
      signal: new AbortController().signal,
    };
    expect(
      runtime.providers
        .catalog(context)
        .find((item) => item.id === "pal.files.open")?.providers,
    ).toEqual([{ id: "pal.file-manager.panel", title: "File Manager" }]);
    expect(
      await runtime.commands.executeHost(
        "pal.files.open",
        { path: "guide.md" },
        context,
        { id: "native.file", sessionId: "s", locale: "en" },
      ),
    ).toEqual({ opened: true });
    expect(opened).toHaveLength(1);
    expect(opened[0]?.id).toBe("pal.file-manager.panel");
    expect(JSON.parse(opened[0]!.resource!)).toMatchObject({
      path: join(root, "guide.md"),
    });
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
