import { namedUiOwner } from "./fixtures/named-ui-owner";
import { readPluginManifest } from "./fixtures/plugin-package";
import { registerHostCommandStubs } from "./host-command-stubs";
import { registerFileNavigation } from "../src/main/plugins/navigation/file-navigation-service";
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
} from "@yomni/contracts";
import { AgentPluginRuntime } from "@yomni/agent-host";
import { ToolRegistry } from "@yomni/tool-runtime";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import { registerClipboardCommands } from "../src/main/plugins/clipboard/clipboard-command-service";
import { unpackBundledPlugins } from "../src/main/plugins/bundled-plugin-packages";

it("activates the shipped review panel with every callable command permission and dispatches clipboard writes", async () => {
  const packages = fileURLToPath(
    new URL("../plugin-packages", import.meta.url),
  );
  const unpacked = await unpackBundledPlugins(
    packages,
    join(packages, "../artifacts/bundled-plugins"),
    "0.1.2",
    ["yomni.git"],
  );
  const directory = join(unpacked, "git");
  const manifest = parsePluginManifest(readPluginManifest(directory));
  const plugin = createRequire(import.meta.url)(
    join(directory, manifest.main!),
  ) as PluginModule;
  const root = await mkdtemp(join(tmpdir(), "yomni-git-register-"));
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => root,
  );
  runtime.add(namedUiOwner("composer"));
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
  runtime.add(namedUiOwner("conversation-views"));
  runtime.add({
    manifest,
    load: async () => plugin,
    readFrontend: async () => ({
      body: new Uint8Array(),
      mime: "text/javascript",
    }),
  });
  try {
    await runtime.reconcile(
      new Set([manifest.id, "yomni.app-conversations", "yomni.composer"]),
    );
    expect(runtime.available(manifest.id)).toBe(true);
    const panel = runtime.ui
      .list("p")
      .find((item) => item.id === "yomni.git.panel");
    expect(panel).toMatchObject({ prepareOnRestore: { resources: true, commands: ["yomni.files.open"] }, restoreVersion: 1 });
    const entry = manifest.hostRenderers![panel!.hostRenderer!]!;
    const module = await readFile(join(directory, entry.root, entry.entry), "utf8");
    expect(module).toContain("preparePanelResources");
    expect(panel?.commands).toContain("yomni.clipboard.write");
    expect(panel?.commands).toContain("yomni.files.open");
    const context = {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    await runtime.commands.executeBound(
      manifest.id,
      "yomni.clipboard.write",
      { text: "exact copied patch" },
      context,
      { id: "yomni.git.panel", sessionId: "s", locale: "en" },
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
    new URL("../plugin-packages", import.meta.url),
  );
  const unpacked = await unpackBundledPlugins(
    packages,
    join(packages, "../artifacts/bundled-plugins"),
    "0.1.2",
    ["yomni.file-manager"],
  );
  const directory = join(unpacked, "file-manager");
  const manifest = parsePluginManifest(readPluginManifest(directory));
  const plugin = createRequire(import.meta.url)(
    join(directory, manifest.main!),
  ) as PluginModule;
  const root = await mkdtemp(join(tmpdir(), "yomni-file-provider-"));
  const opened: { id: string; resource: string | undefined }[] = [];
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => root,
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
  runtime.add(namedUiOwner("conversation-views"));
  runtime.add({
    manifest,
    load: async () => plugin,
    readFrontend: async () => ({
      body: new Uint8Array(),
      mime: "text/javascript",
    }),
  });
  try {
    await runtime.reconcile(new Set([manifest.id, "yomni.app-conversations"]));
    expect(runtime.available(manifest.id)).toBe(true);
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
        .find((item) => item.id === "yomni.files.open")?.providers,
    ).toEqual([{ id: "yomni.file-manager.panel", title: "File Manager" }]);
    expect(
      await runtime.commands.executeHost(
        "yomni.files.open",
        { path: "guide.md" },
        context,
        { id: "native.file", sessionId: "s", locale: "en" },
      ),
    ).toEqual({ opened: true });
    expect(opened).toHaveLength(1);
    expect(opened[0]?.id).toBe("yomni.file-manager.panel");
    expect(JSON.parse(opened[0]!.resource!)).toMatchObject({
      path: join(root, "guide.md"),
    });
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
