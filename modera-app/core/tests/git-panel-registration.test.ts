import { FileNavigationService } from "../apps/desktop/src/main/plugins/navigation/file-navigation-service";
import { DefaultProviderStore } from "../apps/desktop/src/main/plugins/navigation/default-provider-store";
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
  new FileNavigationService(
    new DefaultProviderStore(join(root, "default-providers.json")),
    () => [],
    async () => {},
    async () => undefined,
    () => {},
  ).register(runtime);
  for (const [owner, definitions] of [
    ["fs", FILE_COMMAND_DEFINITIONS],
    ["process", PROCESS_COMMAND_DEFINITIONS],
  ] as const)
    runtime.commands.register(
      owner,
      definitions.map((definition) => ({
        ...definition,
        run: async () => undefined,
      })),
      new AbortController().signal,
      true,
    );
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
    expect(panel?.commands).toContain("clipboard.write");
    expect(panel?.commands).toContain("files.open");
    const context = {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    await runtime.commands.executeBound(
      manifest.id,
      "clipboard.write",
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
