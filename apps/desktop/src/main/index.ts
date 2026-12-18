import {
  ProfileRelocation,
  ProfileRelocationBlockedError,
  profileLocation,
  completeProfileRelocation,
} from "./infrastructure/profile-location";
import { developmentProfileLocation } from "./infrastructure/development-profile.mjs";
import { nativeStorageManagement } from "./platform/storage-management";
import { WindowDelivery } from "./platform/window-delivery";
import { globalShortcutsSource } from "./platform/global-shortcuts-source";
import branding from "../../config/branding.json";
import consoleNode from "../../console-node.json";
import { ModelConversationClient } from "@yomni/plugin-sdk/model-profiles";
import { ComposerInputsClient } from "@yomni/plugin-sdk/composer";
import { configurationLifecycleSource } from "./platform/configuration-lifecycle-source";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import { WorkspaceResourceClient, ConversationFoldersClient } from "@yomni/plugin-sdk/workspace-resources";
import type { ProjectCatalogEvent } from "@yomni/contracts/projects";
import type { ProjectWorktreeIdentities } from "@yomni/contracts/worktrees";
import { createWorkspaceFileNavigation } from "./plugins/navigation/workspace-file-navigation";
import { AsyncResource } from "node:async_hooks";
import { commandsSource } from "./platform/commands-source";
import { ComposerClient } from "@yomni/plugin-sdk/composer-drafts";
import {
  desktopComposerSource,
  DESKTOP_COMPOSER_OWNER,
} from "./plugins/embedded/desktop-composer";
import { uiFramesSource } from "./platform/ui-frames-source";
import { currentNativeWindow } from "./platform/native-window-context";
import { pluginPlatformSource } from "./platform/plugin-platform-source";
import { PluginWindowHost } from "./platform/plugin-window-host";
import { PLATFORM_MAIN_WINDOW_SLOT } from "@yomni/contracts/platform-window";
import { transformImage } from "./platform/image-codec";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import {
  desktopToolsSource,
  DESKTOP_TOOLS_OWNER,
} from "./plugins/embedded/desktop-tools";
import { networkSource } from "./platform/network-source";
import { NativeNetworkAdapter } from "./platform/native-network";
import { WorkPower } from "./platform/work-power";
import { workPowerSource } from "./platform/work-power-source";
import { resourceUsageSource } from "./platform/resource-usage-source";
import { readWorkPowerSupply } from "./platform/work-power-supply";
import { storageSource, measureNativeStorage } from "./platform/storage-source";
import { mkdirSync } from "node:fs";
import { profilePaths } from "./infrastructure/profile-paths";
import { applicationLaunchInput } from "./platform/application-launch-input";
import {
  restoredWindow,
  trackWorkspaceWindow,
} from "./window/workspace-window-state";
import { installBottomPanelShortcut } from "./window/bottom-panel-shortcut";
import { startDevelopmentBridge } from "./plugins/development-bridge";
import { SandboxDocuments } from "./plugin-surfaces/sandbox-documents";
import {
  DirectoryGrantRegistry,
  directoryGrantsSource,
} from "./platform/directory-grants-source";
import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { join, resolve } from "node:path";
import { observeRenderer } from "./infrastructure/renderer-diagnostics";
import { diagnosticError } from "@yomni/contracts";
import { DiagnosticLog } from "./infrastructure/diagnostic-log";
import { diagnosticsSource } from "./platform/diagnostics-source";
import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { parse } from "yaml";
import {
  app,
  dialog,
  BrowserWindow,
  globalShortcut,
  Menu,
  safeStorage,
  screen,
  shell,
  protocol,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
} from "electron";
import { SurfaceService } from "./plugin-surfaces/surface-service";

import { marketFetch } from "./plugins/market-fetch";
import { registerDocumentProtocol } from "./plugin-surfaces/document-protocol";
import { registerSurfaces } from "./plugin-surfaces/register-surfaces";
import { registerWebPreview } from "./web-preview/register-web-preview";
import { TerminalService } from "./terminal/terminal-service";
import { registerTerminal } from "./terminal/register-terminal";
import { appIcon, configureAppTaskbarIcon } from "./window/app-icon";
import { desktopConversationClient } from "./services/conversation-service";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import { currentServiceHandle } from "./plugins/current-service-handle";
import {
  desktopDataSources,
  DESKTOP_DATA_OWNER,
  DESKTOP_WORKSPACE_OWNER,
  DESKTOP_CONTENT_OWNER,
  desktopModelsSource,
  DESKTOP_MODELS_OWNER,
} from "./plugins/embedded/desktop-data";
import { electronPlatformSource } from "./platform/electron-platform-source";
import { nativeNotificationsSource } from "./platform/native-notifications-source";
import { nativeWorkspaceSource } from "./platform/native-workspace-source";
import { nativeBrowserSource } from "./platform/native-browser-source";
import { DesktopWindowService } from "./desktop-windows/desktop-window-service";
import { PluginService } from "./plugins/plugin-service";
import { clearPluginLocalData } from "./plugins/local-data";
import { registerPluginUiIpc } from "./ipc/register-plugin-ui-ipc";
import {
  distributionPaths,
  pluginDirectoryArgument,
} from "./plugins/distribution-paths";
import {
  productPluginRoot,
  type ShippedPluginLocation,
} from "./plugins/product-plugin-root";
import { PluginMarket } from "./plugins/plugin-market";
import product from "../../package.json";
import { PluginRevisionStore } from "./plugins/plugin-revisions";
import { PluginRevisionService } from "./plugins/plugin-revision-service";

import {
  revisionCompiler,
  revisionCompilerPath,
} from "./plugins/revision-compiler";
import { RevisionPreviewRunner } from "./plugins/revision-preview";

import { inspectPluginPackage } from "./plugins/packages/inspect-package";

async function trustedShippedPlugins(
  root: string,
  configFile: string,
  locked?: ReadonlyMap<string, ShippedPluginLocation>,
) {
  const config = parse(await readFile(configFile, "utf8"));
  const selected = new Set(
    Object.keys(config?.profiles?.default?.plugins ?? {}),
  );
  if (locked)
    return Object.fromEntries(
      [...locked]
        .filter(([id]) => selected.has(id))
        .map(([id, location]) => [id, location.directory]),
    );

  const paths: Record<string, string> = {};
  const entries = await readdir(root, { withFileTypes: true }).catch(
    (error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const directory = join(root, entry.name);
    const { manifest } = await inspectPluginPackage(directory, {
      validateResources: false,
    });
    if (selected.has(manifest.id)) paths[manifest.id] = directory;
  }
  return paths;
}

// A renamed Electron executable still starts source apps through default_app.
const releaseRuntime = app.isPackaged && !process.defaultApp;
const applicationName = releaseRuntime ? branding.name : `${branding.name} Dev`;
const applicationId = releaseRuntime ? branding.appId : `${branding.appId}.dev`;
app.setName(applicationName);
if (process.platform === "win32") app.setAppUserModelId(applicationId);
// Yomni's profile root is separate from Electron's Chromium-managed directory.
const home = app.getPath("home");
const requestedProfile =
  process.env.YOMNI_DATA_DIR || process.env.YOMNI_TEST_DATA;
if (releaseRuntime && !requestedProfile) {
  try {
    await completeProfileRelocation(home);
  } catch (error) {
    console.error("Storage relocation failed", error);
    dialog.showErrorBox(
      "Yomni storage",
      error instanceof ProfileRelocationBlockedError
        ? error.message
        : "Could not finish changing the data directory. Your original data is kept. Check free space and choose a new empty directory to retry.",
    );
  }
}
const sharedDevelopment =
  !releaseRuntime &&
  !requestedProfile &&
  process.env.YOMNI_DEV_PRODUCTION_DATA === "1";
delete process.env.YOMNI_DEV_PRODUCTION_DATA;
const paths = profilePaths(
  releaseRuntime || sharedDevelopment
    ? profileLocation(home, requestedProfile)
    : developmentProfileLocation(home, requestedProfile),
  sharedDevelopment ? "electron-dev" : "electron",
);
const profileRelocation = new ProfileRelocation(
  home,
  paths.root,
  !releaseRuntime || !!requestedProfile,
);
for (const directory of [paths.electron, paths.logs])
  mkdirSync(directory, { recursive: true });
const diagnostics = new DiagnosticLog(
  paths.logs,
  releaseRuntime ? app.getVersion() : product.version,
);
void diagnostics.record("desktop", { operation: "app.start", level: "info" });
process.on("uncaughtExceptionMonitor", (cause, origin) => {
  diagnostics.fatal(cause, origin);
});
let diagnosticSurfaces: SurfaceService | undefined;
function rendererSource(contents: Electron.WebContents) {
  const owner = applicationWindows?.diagnosticOwner(contents.id);
  if (owner) return { owner, component: "application" as const };
  if (diagnosticSurfaces) {
    try {
      return {
        owner: diagnosticSurfaces.commandOwner(contents),
        component: "plugin" as const,
      };
    } catch {
      /* Auxiliary or foreign contents. */
    }
  }
  return undefined;
}
app.on("render-process-gone", (_event, contents, details) => {
  if (details.reason !== "clean-exit")
    void diagnostics.record(rendererSource(contents)?.owner ?? "desktop", {
      level: "error",
      exitCode: details.exitCode,
      operation: "renderer." + details.reason,
    });
});
app.on("child-process-gone", (_event, details) => {
  if (details.reason !== "clean-exit")
    void diagnostics.record("desktop", {
      level: "error",
      operation: "child." + details.reason,
      exitCode: details.exitCode,
      processType: details.type,
    });
});
app.on("web-contents-created", (_event, contents) => {
  observeRenderer(contents, diagnostics, rendererSource);
});
app.setPath("userData", paths.electron);
app.setPath("sessionData", paths.electron);

protocol.registerSchemesAsPrivileged([
  {
    scheme: "yomni-application",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
  {
    scheme: "yomni-sandbox-document",
    privileges: { standard: true, secure: true },
  },
  {
    scheme: "yomni-plugin-document",
    privileges: { standard: true, secure: true },
  },
  {
    scheme: "yomni-plugin-ui",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

const mainWindows = new Set<BrowserWindow>();
installBottomPanelShortcut(mainWindows);
let applicationWindows: PluginWindowHost | undefined;
let desktopWindows: DesktopWindowService | undefined;
let applicationReady = false;
let requestApplicationQuit = () => app.quit();
let launchSequence = 0;
let pendingApplicationInput = applicationLaunchInput(
  process.argv,
  process.cwd(),
  launchSequence++,
);
const primaryInstance =
  !!process.env.YOMNI_TEST_DATA || app.requestSingleInstanceLock();
if (!primaryInstance) {
  app.quit();
}
function forwardLaunch(args: readonly string[], cwd: string) {
  const next = applicationLaunchInput(args, cwd, launchSequence++);
  const link = pendingApplicationInput.conversationLink;
  pendingApplicationInput =
    !applicationReady && link && !next.conversationLink
      ? { ...next, conversationLink: link }
      : next;
  if (applicationReady)
    applicationWindows?.setInput(showMainWindow(), pendingApplicationInput);
}
app.on("second-instance", (_event, args, cwd) => forwardLaunch(args, cwd));

function createWindow(): BrowserWindow {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const restored = restoredWindow();
  const nativeTitleBarOverlay = process.platform !== "darwin";
  const window = new BrowserWindow({
    title: applicationName,
    width: Math.min(1400, width),
    height: Math.min(900, height),
    ...(restored?.bounds ?? {}),
    minWidth: 560,
    minHeight: 600,
    show: false,
    backgroundColor: "#edf1f6",
    icon: appIcon(),
    titleBarStyle: "hidden",
    titleBarOverlay: nativeTitleBarOverlay
      ? { color: "#01000000", symbolColor: "#536178", height: 40 }
      : false,
    webPreferences: {
      preload: join(__dirname, "../preload/application.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Only host-issued guests pass GuestPageHost's will-attach-webview admission.
      webviewTag: true,
    },
  });

  configureAppTaskbarIcon(window, applicationId, releaseRuntime);
  if (!releaseRuntime)
    window.on("page-title-updated", (event) => event.preventDefault());
  if (restored?.maximized) window.maximize();
  trackWorkspaceWindow(window);
  mainWindows.add(window);
  window.once("closed", () => {
    mainWindows.delete(window);
    if (mainWindows.size === 0) desktopWindows?.closeAll();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  return window;
}

/** Window visibility is native policy; sign-in content is chosen by the frontend. */
function showMainWindow(prepared?: BrowserWindow): BrowserWindow {
  const existing = [...mainWindows].find((window) => !window.isDestroyed());
  const window = existing ?? createWindow();
  if (!existing || window === prepared) {
    applicationWindows!.setInput(window, pendingApplicationInput);
    applicationWindows!.attach(window, PLATFORM_MAIN_WINDOW_SLOT, {
      nativeTitleBarOverlay: process.platform !== "darwin",
    });
  }
  const reveal = () => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  if (window.webContents.isLoadingMainFrame())
    window.once("ready-to-show", reveal);
  else reveal();
  return window;
}

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  if (process.platform === "win32")
    process.env.YOMNI_CONSOLE_NODE = releaseRuntime
      ? join(process.resourcesPath, "console-node", "node.exe")
      : resolve(
          __dirname,
          "../../artifacts/console-node",
          consoleNode.version,
          process.arch,
          "console-node",
          "node.exe",
        );
  const startupStages: { stage: string; ms: number }[] = [];
  const startupMark = (stage: string) => {
    if (process.env.YOMNI_STARTUP_PROFILE === "1")
      startupStages.push({ stage, ms: Math.round(process.uptime() * 1000) });
  };
  startupMark("ready");
  Menu.setApplicationMenu(null);
  const bundledConfig = releaseRuntime
    ? join(process.resourcesPath, "config/default.yml")
    : resolve(__dirname, "../../config/default.yml");
  const shippedPlugins = releaseRuntime
    ? join(process.resourcesPath, "plugins")
    : resolve(__dirname, "../../artifacts/product-plugins");
  const selectedPluginRoot =
    pluginDirectoryArgument(process.argv) ??
    process.env.YOMNI_PLUGINS_DIR ??
    process.env.YOMNI_PLUGINS_DIR;
  const trustedCorePluginsDirectory =
    process.env.YOMNI_TRUSTED_CORE_PLUGINS_DIR ??
    process.env.YOMNI_TRUSTED_CORE_PLUGINS_DIR;
  const configurationOverride = process.env.YOMNI_CONFIG;
  const developmentBridgeDirectory = process.env.YOMNI_DEV_BRIDGE_DIR;
  const shippedPreparation =
    releaseRuntime || !selectedPluginRoot
      ? productPluginRoot(
          shippedPlugins,
          releaseRuntime ? app.getVersion() : product.version,
        )
      : undefined;
  // Start Chromium's hidden renderer alongside package I/O. The declared
  // frontend is attached when its providers and IPC handlers are ready.
  const preparedWindow = createWindow();
  const lockedShippedPaths = await shippedPreparation;
  const sandboxDocuments = new SandboxDocuments();
  startupMark("bundled-prepared");
  // Install the native Chromium transport; the ordinary network owner loads and applies its own preferences.
  const windowDelivery = new WindowDelivery();
  const nativeNetwork = new NativeNetworkAdapter();
  nativeNetwork.start();
  const workPower = new WorkPower(powerSaveBlocker);
  let powerCheck: AbortController | undefined;
  const refreshSupply = () => {
    powerCheck?.abort();
    const { signal } = (powerCheck = new AbortController());
    workPower.setSupply("unknown");
    void readWorkPowerSupply(process.platform, process.env.SystemRoot, signal)
      .then((supply) => {
        if (!signal.aborted) workPower.setSupply(supply);
      });
  };
  powerMonitor.on("on-ac", refreshSupply);
  powerMonitor.on("on-battery", refreshSupply);
  powerMonitor.on("resume", refreshSupply);
  refreshSupply();
  const nativeHandle = (owner: string, alias: string) =>
    currentServiceHandle(
      () => plugins.serviceHandle(owner, alias),
      (scope) => plugins.admitNativeServiceHandle(owner, alias, scope?.signal),
    );
  const domainHandle = (alias: string) =>
    nativeHandle(DESKTOP_DATA_OWNER, alias);
  const getAttachmentHandle = (alias: string) =>
    nativeHandle(DESKTOP_CONTENT_OWNER, alias);
  const attachments = new AttachmentClient({
    content: getAttachmentHandle("attachmentContent"),
    catalog: getAttachmentHandle("attachmentCatalog"),
    uploads: getAttachmentHandle("attachmentUploads"),
    imports: getAttachmentHandle("attachmentImports"),
    materialsRead: getAttachmentHandle("attachmentMaterialsRead"),
    materialsWrite: getAttachmentHandle("attachmentMaterialsWrite"),
  });
  const conversations = desktopConversationClient(
    conversationWorkflowClient({
      query: domainHandle("workflowQuery"),
      write: domainHandle("workflowWrite"),
      runs: domainHandle("workflowRuns"),
      queue: domainHandle("workflowQueue"),
    }),
    {
      resolve: (projectId, resourceId, path) =>
        workspaceBindings.resolveBinding(projectId, resourceId, path),
    },
  );
  const workspaceBindings = new ConversationWorkspaceClient(
    nativeHandle(DESKTOP_WORKSPACE_OWNER, "workspaceBindings"),
  );
  const workspaceResources = new WorkspaceResourceClient(
    nativeHandle(DESKTOP_WORKSPACE_OWNER, "workspaceResources"),
  );
  const conversationFolders = new ConversationFoldersClient(nativeHandle(DESKTOP_WORKSPACE_OWNER,"conversationFolders"));
  const projectCatalog = nativeHandle(DESKTOP_WORKSPACE_OWNER, "projects");
  const worktreeCatalog = nativeHandle(
    DESKTOP_WORKSPACE_OWNER,
    "worktreeCatalog",
  );
  const workspaceFileNavigation = AsyncResource.bind(
    createWorkspaceFileNavigation({
      projects: async (signal) =>
        (
          (await projectCatalog.call(
            "snapshot",
            {},
            { signal },
          )) as ProjectCatalogEvent
        ).snapshot.items,
      resources: (signal) => workspaceResources.list({ signal }),
      worktrees: (projectId, paths, signal) =>
        worktreeCatalog.call(
          "identities",
          { paths },
          { projectId, signal },
        ) as Promise<ProjectWorktreeIdentities>,
      conversations,
      bindings: workspaceBindings,
    }),
  );
  let nativeWorkspaceBindings =
    (): readonly import("@yomni/contracts/ui-frames").NativeUiBinding[] => [];
  let terminalResourcePanels = (): ReturnType<TerminalService["resourcePanels"]> => new Map();
  const modelHandle = (alias: string) =>
    nativeHandle(DESKTOP_MODELS_OWNER, alias);
  const modelChoices = new ModelConversationClient(modelHandle("profiles"));
  const directoryGrants = new DirectoryGrantRegistry(async (owner) => {
    const path = join(paths.pluginStorage, owner);
    await mkdir(path, { recursive: true });
    return path;
  });
  const plugins: PluginService = new PluginService(
    join(paths.plugins, "plugins.json"),
    paths.pluginStorage,
    [],
    {
      profileRoot: paths.root,
      terminalAccount: () => {
        const connection = plugins.serviceConnections(DESKTOP_WORKSPACE_OWNER)
          .find((item) => item.alias === "accountSession" && !item.selection);
        if (connection && !connection.binding &&
          (connection.state === "provider-disabled" || connection.state === "provider-missing"))
          return undefined;
        return nativeHandle(DESKTOP_WORKSPACE_OWNER, "accountSession");
      },
      clearLocalData: clearPluginLocalData,
      directoryGrants,
      diagnostics,
      embeddedSources: [
        diagnosticsSource(diagnostics, {
          async open() {
            currentNativeWindow();
            if (await shell.openPath(paths.logs))
              throw new Error("Could not open logs");
          },
          async save(hours, signal) {
            const result = await dialog.showSaveDialog(currentNativeWindow(), {
              defaultPath:
                "Yomni-diagnostics-" +
                new Date().toISOString().replace(/[:.]/g, "-") +
                ".zip",
              filters: [{ name: "ZIP", extensions: ["zip"] }],
            });
            if (result.canceled || !result.filePath) return { saved: false };
            signal.throwIfAborted();
            const data = await diagnostics.archive(hours, () => ({
              plugins: plugins.list(null).plugins,
              processes: app.getAppMetrics(),
            }));
            signal.throwIfAborted();
            await writeFile(result.filePath, data);
            return { saved: true };
          },
        }),
        ...desktopDataSources,
        desktopToolsSource,
        desktopComposerSource,
        networkSource(nativeNetwork),
        workPowerSource(workPower),
        globalShortcutsSource(globalShortcut),
        resourceUsageSource({
          applicationMetrics: () => app.getAppMetrics(),
          processInventory: () => {
            const terminals = terminalResourcePanels();
            return plugins.processResourceInventory().map((entry) => {
              const terminal = terminals.get(entry.id);
              return terminal && terminal.owner === entry.owner
                ? { ...entry, ...terminal }
                : entry;
            });
          },
        }),
        storageSource({
          ...nativeStorageManagement(profileRelocation, () =>
            requestApplicationQuit(),
          ),
          measure: (signal) =>
            measureNativeStorage(paths.root, paths.pluginStorage, signal),
        }),
        directoryGrantsSource(directoryGrants),
        configurationLifecycleSource({
          forget: (scope) => plugins.forgetConfiguration(scope),
        }),
        commandsSource({
          list: (context) =>
            plugins.commandList(context.projectId ?? "", context.sessionId),
          executeMenu: (input, context) => {
            currentNativeWindow();
            return plugins.invokeMenu(
              input.id,
              {
                ...(context.projectId ? { projectId: context.projectId } : {}),
                sessionId: context.sessionId ?? "",
                runId: "user-interface",
                signal: context.signal,
              },
              input.locale,
            );
          },
          execute: (input, context) => {
            currentNativeWindow();
            return plugins.executeHostCommand(
              input.id,
              input.input,
              {
                ...(context.projectId ? { projectId: context.projectId } : {}),
                ...(input.workspacePath
                  ? { workspacePath: input.workspacePath }
                  : {}),
                sessionId: context.sessionId ?? "",
                runId: "user-interface",
                signal: context.signal,
              },
              input.locale,
            );
          },
        }),
        pluginPlatformSource({
          get plugins() {
            return plugins;
          },
          get market() {
            return market;
          },
          get revisions() {
            return revisions;
          },
          pickDirectory: async () => {
            const result = await dialog.showOpenDialog(currentNativeWindow(), {
              properties: ["openDirectory"],
            });
            return result.canceled ? null : (result.filePaths[0] ?? null);
          },
          pickPackage: async () => {
            const result = await dialog.showOpenDialog(currentNativeWindow(), {
              properties: ["openFile"],
              filters: [
                { name: "Yomni npm / offline plugin", extensions: ["tgz"] },
              ],
            });
            return result.canceled ? null : (result.filePaths[0] ?? null);
          },
          publicUi: {
            list: () => plugins.publicCapabilities.list(currentNativeWindow()),
            respond: (id, value) =>
              plugins.publicCapabilities.respond(
                currentNativeWindow(),
                id,
                value,
              ),
            action: (id, action) =>
              plugins.publicCapabilities.action(
                currentNativeWindow(),
                id,
                action,
              ),
            subscribe: (listener) =>
              plugins.publicCapabilities.subscribe(
                currentNativeWindow(),
                listener,
              ),
          },
          subscribeTasks: (listener) => plugins.onTaskChanged(listener),
        }),
        desktopModelsSource,
        uiFramesSource({
          nativeBindings: () => nativeWorkspaceBindings(),
          snapshot: (id) => surfaces.frameSnapshot(currentNativeWindow(), id),
          action: (id, action) =>
            surfaces.frameAction(currentNativeWindow(), id, action),
        }),
        nativeNotificationsSource(),
        nativeWorkspaceSource(),
        nativeBrowserSource(),
        electronPlatformSource({
          windowDelivery: {
            deliver: (topic, payload, source, signal) =>
              windowDelivery.request(
                currentNativeWindow().webContents,
                source,
                topic,
                payload,
                signal,
              ),
          },
          application: {
            info: () => ({
              platform: process.platform,
              arch: process.arch,
              version: app.getVersion(),
              packaged: releaseRuntime,
              executable: process.execPath,
              resourcesPath: process.resourcesPath,
            }),
            quit: () => {
              setTimeout(() => requestApplicationQuit(), 150).unref();
            },
          },
          shell,
          images: {
            transform: transformImage,
            inspect: (bytes) => {
              const image = nativeImage.createFromBuffer(Buffer.from(bytes));
              const size = image.getSize();
              return {
                empty: image.isEmpty(),
                width: size.width,
                height: size.height,
              };
            },
          },
          secureStorage: {
            available: () => safeStorage.isEncryptionAvailable(),
            encrypt: (value) =>
              safeStorage.encryptString(value).toString("base64"),
            decrypt: (ciphertext) =>
              safeStorage.decryptString(Buffer.from(ciphertext, "base64")),
          },
          openers: {
            list: (projectId) => plugins.listOpeners(projectId),
            open: (id, directory, projectId) =>
              plugins.openProjectWith(id, directory, projectId),
          },
        }),
      ],
      importChatFile: (path) => attachments.importFile(path),
      // The packaged lock selects exact plugin locations. Explicit development
      // and external roots still use ordinary directory discovery.
      ...distributionPaths(
        releaseRuntime,
        process.resourcesPath,
        __dirname,
        selectedPluginRoot,
        process.env.YOMNI_DEFAULT_CONFIG ??
          process.env.YOMNI_DEFAULT_CONFIG ??
          bundledConfig,
        lockedShippedPaths ? null : undefined,
      ),
      ...(lockedShippedPaths
        ? { shippedPluginDirectories: lockedShippedPaths }
        : {}),
      ...(!releaseRuntime
        ? {
            developmentDefaults: resolve(
              __dirname,
              "../../config/development.yml",
            ),
          }
        : {}),
      development: !releaseRuntime && !!process.env.YOMNI_DEV_BRIDGE_DIR,
      workspaceFileNavigation,
      conversationFolderRoots: async (context) => (await conversationFolders.list(context)).flatMap(folder=>folder.path ? [folder.path] : []),
      configurationWorkspace: async (projectId, sessionId) =>
        (
          await workspaceBindings.context({
            ...(projectId && projectId !== "independent" ? { projectId } : {}),
            ...(sessionId ? { sessionId } : {}),
          })
        ).path,
      trustedBundled: releaseRuntime
        ? await trustedShippedPlugins(
            shippedPlugins,
            bundledConfig,
            lockedShippedPaths,
          )
        : trustedCorePluginsDirectory || !selectedPluginRoot
          ? await trustedShippedPlugins(
              trustedCorePluginsDirectory
                ? resolve(trustedCorePluginsDirectory)
                : shippedPlugins,
              process.env.YOMNI_DEFAULT_CONFIG ??
                process.env.YOMNI_DEFAULT_CONFIG ??
                resolve(__dirname, "../../config/default.yml"),
            )
          : {},
      // Which plugins exist and which are on is a configuration question, not
      // a code one, so it is answered by these layers rather than an import.
      globalComposition: join(paths.settings, "config.yml"),
      ...(configurationOverride
        ? { overlayComposition: resolve(configurationOverride) }
        : {}),
    },
  );
  const toolHandle = (alias: string) =>
    nativeHandle(DESKTOP_TOOLS_OWNER, alias);
  const tools = new AgentToolsClient({
    catalog: toolHandle("catalog"),
    management: toolHandle("management"),
    approvals: toolHandle("approvals"),
  });
  plugins.toolsClient = tools;
  desktopWindows = new DesktopWindowService();
  plugins.desktopWindows = desktopWindows;
  const market = new PluginMarket(
    paths.pluginMarket,
    plugins,
    releaseRuntime ? app.getVersion() : product.version,
    {
      defaults: releaseRuntime
        ? join(process.resourcesPath, "market-source.json")
        : resolve(__dirname, "../../market-source.json"),
      request: marketFetch,
    },
  );
  const marketReady = market.initialize();
  await plugins.initialize(async () => {
    await marketReady;
    await market.applyPending();
  }, PLATFORM_MAIN_WINDOW_SLOT).catch((error) => {
    void diagnostics.failure("desktop", "plugin.initialize", error);
    throw error;
  });
  startupMark("window-plugins-initialized");
  void plugins.initializeRetainedTerminals()?.catch((error) =>
    diagnostics.failure("desktop", "terminal.reconnect.initialize", error),
  );
  applicationWindows = new PluginWindowHost({
    delivery: windowDelivery,
    preload: join(__dirname, "../preload/application.cjs"),
    select: (slot) => plugins.windowFrontend(slot),
    frontend: (owner, name) => {
      const frontend = plugins.frontend(owner, "", name);
      return {
        owner,
        frontend: name,
        entry: frontend.entry,
        signal: plugins.resourceSignal(owner),
        read: frontend.read,
      };
    },
    handle: (owner, alias, scope, binding) =>
      plugins.frontendServiceHandle(owner, alias, scope, binding),
    changed: (listener) => plugins.onUiChanged(listener),
  });
  app.once("will-quit", () => applicationWindows?.dispose());
  const revisionStore = new PluginRevisionStore(paths.pluginRevisions);
  const previewRunner = new RevisionPreviewRunner(
    revisionStore,
    join(__dirname, "revision-preview.worker.cjs"),
    (directory, digest, signal) =>
      market.prepareRevision(directory, digest, signal),
  );
  const revisions = new PluginRevisionService(
    revisionStore,
    revisionCompiler(
      revisionCompilerPath(releaseRuntime, process.resourcesPath, __dirname),
    ),
    plugins,
    {
      prepare: (directory, digest, signal) =>
        market.prepareRevision(directory, digest, signal),
    },
    {
      runner: previewRunner,
      confirm: async (record, purpose) => {
        const result = await dialog.showMessageBox({
          type: "warning",
          title: "Yomni · 可信插件预览 / Trusted plugin preview",
          message: `${purpose === "preview" ? "预览 / Preview" : "启用 / Enable"}: ${record.manifest!.name} @ ${record.manifest!.version}`,
          detail: `${purpose === "preview" ? "此操作在独立进程运行候选 Node 代码，仅隔离崩溃，不限制文件、网络或程序访问。不注入生产模型凭据，使用独立临时存储。" : "此操作在当前应用中启用候选 Node 代码，可访问当前用户的文件、网络与程序，并使用该插件的实际存储。"}仅运行你信任的代码。\nTrusted Node code, not a security sandbox.\n\nRevision: ${record.id}\nSHA-256: ${record.artifactDigest}\nPermissions: ${record.manifest!.permissions.join(", ") || "none"}`,
          buttons: [
            "取消 / Cancel",
            purpose === "preview"
              ? "信任并预览 / Trust and preview"
              : "信任并启用 / Trust and enable",
          ],
          defaultId: 0,
          cancelId: 0,
        });
        return result.response === 1;
      },
    },
  );

  plugins.sandboxDocuments = (_owner, input, context) =>
    sandboxDocuments.preview(input, context);
  let webPages: ReturnType<typeof registerWebPreview>;
  const composerInputs = new ComposerInputsClient({
    query: nativeHandle(DESKTOP_COMPOSER_OWNER, "inputsQuery"),
    operations: nativeHandle(DESKTOP_COMPOSER_OWNER, "inputsOperations"),
  });
  // Panel admission resolves the host's current workspace binding, which can
  // require SSH metadata. Keep that lookup out of the initiating command's
  // permission budget while leaving panel commands in their own context.
  const uiWorkspaceBindings = {
    context: AsyncResource.bind(
      workspaceBindings.context.bind(workspaceBindings),
    ),
  };
  const requestUi = registerPluginUiIpc(
    plugins,
    tools,
    () => webPages,
    sandboxDocuments,
    uiWorkspaceBindings,
    (contents) => applicationWindows!.signal(contents),
    () => surfaces,
    diagnostics,
  );
  const surfaces = new SurfaceService(
    plugins,
    conversations,
    requestUi,
    uiWorkspaceBindings,
    attachments,
    new ComposerClient(nativeHandle(DESKTOP_COMPOSER_OWNER, "drafts")),
    modelChoices,
    composerInputs,
  );
  diagnosticSurfaces = surfaces;
  registerSurfaces(surfaces, {
    menuFrontends: {
      preload: (parent) =>
        applicationWindows?.has(parent)
          ? join(__dirname, "../preload/application.cjs")
          : undefined,
      load: async (parent, popup, frontend) => {
        if (!applicationWindows)
          throw new Error("Application frontends unavailable");
        await applicationWindows.loadChild(parent, popup, frontend);
      },
    },
  });
  const runtimeWorkspace = async (projectId: string, sessionId: string) => {
    const workspace = await workspaceBindings.context({
      ...(projectId && projectId !== "independent" ? { projectId } : {}),
      ...(sessionId ? { sessionId } : {}),
    });
    if (!workspace.path)
      throw new Error("Select a workspace resource for this conversation");
    return workspace.path;
  };
  const terminals = new TerminalService(surfaces, plugins, runtimeWorkspace);
  nativeWorkspaceBindings = () => terminals.nativeBindings();
  terminalResourcePanels = () => new Map([
    ...terminals.resourcePanels(),
    ...requestUi.resourcePanels(),
  ]);
  registerTerminal(terminals);
  registerDocumentProtocol(plugins);
  webPages = registerWebPreview(surfaces);
  plugins.webPages = (owner, command, context, ownerSignal) =>
    webPages.execute(owner, command, context, ownerSignal);
  plugins.panels = (owner, id, resource, context, close, options) =>
    close
      ? surfaces.closePluginPanel(owner, context, id, resource)
      : surfaces.openPluginPanel(owner, context, id, resource, options);
  plugins.revealPanel = (owner, id, resource, context, target, task) =>
    surfaces.revealPluginPanel(owner, context, id, resource, target, task);
  let closing = false;
  let closed = false;
  const shutdownMark = (phase: string) => {
    if (process.env.YOMNI_STARTUP_PROFILE === "1")
      console.info("[yomni.shutdown]", phase);
  };
  // Drain the owners while Node is running normally, then enter Electron quit.
  // Every UI uses the same application port; closing a window still asks its UI.
  requestApplicationQuit = () => {
    if (closed) return app.quit();
    if (closing) return;
    closing = true;
    powerCheck?.abort();
    powerMonitor.off("on-ac", refreshSupply);
    powerMonitor.off("on-battery", refreshSupply);
    powerMonitor.off("resume", refreshSupply);
    workPower.close();
    shutdownMark("begin");
    // A surface close normally ends its PTY. Release the explicitly retained
    // workers before any panel disposes its scoped port.
    if (!profileRelocation.pending) plugins.prepareTerminalShutdown();
    applicationWindows?.beginQuit();
    for (const window of mainWindows) if (!window.isDestroyed()) window.hide();
    desktopWindows?.dispose();
    surfaces.disposeAll();
    terminals.dispose();
    shutdownMark("documents-released");
    void Promise.allSettled([
      previewRunner.close().finally(() => shutdownMark("preview-stopped")),
      plugins.close().finally(() => shutdownMark("plugins-stopped")),
    ])
      .then(async (results) => {
        if (profileRelocation.pending) {
          try {
            if (results.some((result) => result.status === "rejected"))
              throw new Error("Some data owners could not close");
            await plugins.releaseTerminalsForRelocation();
            if (await profileRelocation.prepareRestart()) app.relaunch();
          } catch (error) {
            console.error("Storage relocation failed", error);
            dialog.showErrorBox(
              "Yomni storage",
              "Could not finish changing the data directory. Your original data is kept. Restart Yomni, check free space and choose a new empty directory to retry.",
            );
          }
        }
      })
      .finally(() => {
        closed = true;
        shutdownMark("native-quit");
        app.quit();
      });
  };
  app.on("before-quit", (event) => {
    if (closed) return;
    event.preventDefault();
    requestApplicationQuit();
  });
  startupMark("services-initialized");
  if (process.env.YOMNI_STARTUP_PROFILE === "1")
    console.info("[yomni.startup]", JSON.stringify(startupStages));
  applicationReady = true;
  const primaryWindow = showMainWindow(preparedWindow);
  const finishStartup = () => {
    clearTimeout(paintDeadline);
    if (!primaryWindow.isDestroyed())
      primaryWindow.webContents.ipc.off(
        "yomni.application.content-ready",
        finishStartup,
      );
    if (closing) return;
    void plugins
      .finishStartup()
      .then(() => {
        const catalog = plugins.list(null);
        for (const { manifest, error, issues, enabled } of catalog.plugins) {
          if (!enabled || (!error && !issues.length)) continue;
          void diagnostics.record(manifest.id, {
            operation: "plugin.activation",
            version: manifest.version,
            level: "error",
            ...diagnosticError(error ?? issues[0]),
          });
        }
        for (const issue of catalog.errors)
          void diagnostics.failure("desktop", "plugin.discovery", issue.message);
        if (process.env.YOMNI_STARTUP_PROFILE === "1")
          console.info("[yomni.startup.background]", Math.round(process.uptime() * 1000));
      })
      .catch((error) => diagnostics.failure("desktop", "plugin.startup", error));
  };
  // A disabled window contribution or failed document must still allow the
  // application's automatic background services to start.
  const paintDeadline = setTimeout(finishStartup, 2000);
  primaryWindow.webContents.ipc.once(
    "yomni.application.content-ready",
    finishStartup,
  );
  if (!releaseRuntime && developmentBridgeDirectory) {
    const closeBridge = await startDevelopmentBridge({
      directory: developmentBridgeDirectory,
      plugins,
      confirm: async (manifests) =>
        (
          await dialog.showMessageBox({
            type: "question",
            title: "连接开发插件",
            message: "允许这些本地插件在开发版运行？",
            detail: manifests
              .map((m) => `${m.id}\n权限：${m.permissions.join(", ") || "无"}`)
              .join("\n\n"),
            buttons: ["连接", "取消"],
            defaultId: 0,
            cancelId: 1,
          })
        ).response === 0,
      reload: (ids) => surfaces.reloadDevelopmentViews(ids),
    });
    app.once("will-quit", () => {
      void closeBridge();
    });
  }
  market.start();
  app.once("will-quit", () => market.stop());

  app.on("activate", () => {
    showMainWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
