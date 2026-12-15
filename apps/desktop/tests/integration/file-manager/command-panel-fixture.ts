import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginUiRequest } from "@yomni/contracts";
import {
  REMOTE_WORKSPACE_READ,
  REMOTE_WORKSPACE_WRITE,
} from "@yomni/contracts/ssh";
import type { RemoteWorkspaceTransport } from "@yomni/plugin-sdk/workspace-transport";
import { FileCommandService } from "../../../src/main/plugins/files/file-command-service";
import { registerFileNavigation } from "../../../src/main/plugins/navigation/file-navigation-service";
import { registerBrowserNavigation } from "../../../src/main/plugins/navigation/browser-navigation-service";
import { ProcessCommandService } from "../../../src/main/processes/process-command-service";
import { nativeWorkspaceSource } from "../../../src/main/platform/native-workspace-source";
import { builtSource } from "../../../../../tools/test-fixtures/run-owner";
import { pluginPath } from "../../../tools/workspace-paths.mjs";
import { declaredUiSlot } from "../../fixtures/declared-ui-slot";

const disposers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

/** Actual kernel/UI admission and native file policy; remote I/O uses ordinary reference services. */
export async function panel(
  workspacePath: string,
  transport?: RemoteWorkspaceTransport,
) {
  const storage = await mkdtemp(join(tmpdir(), "yomni-panel-commands-"));
  const lifetime = new AbortController();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(storage, id),
  );
  const files = new FileCommandService(
    join(storage, "grants.json"),
    () => "test",
  );
  await files.initialize();
  files.register(runtime);
  registerFileNavigation(runtime);
  registerBrowserNavigation(runtime);
  new ProcessCommandService(runtime, () => lifetime.signal).register();
  runtime.add(nativeWorkspaceSource());
  const panelOwner = declaredUiSlot(
    pluginPath("app-conversations"),
    "yomni.app-conversations.panels",
  );
  runtime.add(panelOwner);
  const source = await builtSource("file-manager");
  runtime.add(source);
  // The terminal owns the optional open-in-terminal action and consumes model permissions.
  const { id, name, version, apiVersion, declarations } = (await builtSource("models")).manifest;
  const permissions = declarations?.provides?.permissions?.filter(
    ({ id }) => id === "yomni.models.use" || id === "yomni.models.generate",
  ) ?? [];
  runtime.add({
    manifest: {
      id, name, version, apiVersion, main: "test", permissions: [],
      contributions: ["permissions"], declarations: { provides: { permissions } },
    },
    load: async () => ({ activate: async () => ({ permissions }) }),
  });
  runtime.add(await builtSource("terminal"));
  const enabled = new Set([
    source.manifest.id,
    panelOwner.manifest.id,
    id,
    "yomni.native-workspace",
    "yomni.terminal",
  ]);
  if (transport) {
    const id = "test.remote-workspace";
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: "Remote workspace protocol fixture",
        version: "1",
        apiVersion: 1,
        main: "test",
        permissions: ["yomni.fs.read", "yomni.fs.write"],
        declarations: {},
        provides: {
          [`${id}.read`]: REMOTE_WORKSPACE_READ,
          [`${id}.write`]: REMOTE_WORKSPACE_WRITE,
        },
      }),
      load: async () => ({
        activate: async () => ({
          services: Object.fromEntries(
            [
              ["read", REMOTE_WORKSPACE_READ, "yomni.fs.read"],
              ["write", REMOTE_WORKSPACE_WRITE, "yomni.fs.write"],
            ].map(([name, contract, permission]) => [
              `${id}.${name}`,
              {
                ...(contract as typeof REMOTE_WORKSPACE_READ),
                methods: {
                  status: {
                    requiredPermissions: [permission as string],
                    call: async () => ({ connected: () => true }),
                  },
                  file: {
                    requiredPermissions: [permission as string],
                    call: async (input: unknown) => {
                      const { operation, args } = input as {
                        operation: string;
                        args: unknown[];
                      };
                      return transport.file(operation, args);
                    },
                  },
                },
              },
            ]),
          ),
        }),
      }),
    });
    enabled.add(id);
  }
  disposers.push(async () => {
    lifetime.abort();
    await runtime.close();
    files.dispose();
    await rm(storage, { recursive: true, force: true });
  });
  await runtime.reconcile(enabled);
  const failed = runtime
    .list()
    .filter((item) => enabled.has(item.manifest.id) && item.state !== "active");
  if (failed.length)
    throw new Error(
      failed.map((item) => `${item.manifest.id}: ${item.error}`).join("; "),
    );
  const context = {
    workspacePath,
    projectId: "p",
    sessionId: "s",
    runId: "test",
    signal: lifetime.signal,
  };
  const request: PluginUiRequest = {
    id: "yomni.file-manager.panel",
    sessionId: "s",
    locale: "zh-CN",
  };
  return {
    context,
    request,
    render: (boundRequest = request, boundContext = context) =>
      runtime.ui.request(boundRequest, boundContext),
    run: (
      name: string,
      input: unknown,
      boundRequest = request,
      boundContext = context,
    ) =>
      runtime.ui.command(
        boundRequest,
        boundContext,
        `yomni.file-manager.${name}`,
        input,
      ) as Promise<any>,
  };
}
