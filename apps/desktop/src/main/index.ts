import { StorageUsageService } from "./services/storage-usage-service";
import { LocalEmbeddingService } from "./services/local-embedding-service";
import { ipcMain } from "electron";
import { mkdirSync } from "node:fs";
import { profilePaths } from "./infrastructure/profile-paths";
import {
  restoredWindow,
  trackWorkspaceWindow,
} from "./window/workspace-window-state";
import { DesktopShell } from "./window/desktop-shell";
import { installBottomPanelShortcut } from "./window/bottom-panel-shortcut";
import { AccountWindows } from "./window/account-windows";
import { createLoginWindow } from "./window/login-window";
import { UserAccountService } from "./users/user-account-service";
import {
  installAccountIpcGuard,
  registerUserAccounts,
} from "./users/register-user-accounts";
import { SshService } from "./ssh/ssh-service";
import { AppUpdateService } from "./updates/app-update-service";
import { registerAppUpdates } from "./updates/register-app-updates";
import {
  installedWindowsApplication,
  prepareWindowsUpdate,
} from "./updates/windows-update";
import { requiredHostCapabilities } from "@anypal/contracts";
import { registerSsh } from "./ssh/register-ssh";
import { installRemoteWorkspaceTransport } from "@anypal/plugin-sdk/workspace-transport";
import { startDevelopmentBridge } from "./plugins/development-bridge";
import { configureResourceArtifacts } from "./infrastructure/resource-artifacts";
import { SandboxDocuments } from "./plugin-surfaces/sandbox-documents";
import { ArtifactDirectories } from "./plugins/files/artifact-directories";
import { modelEfforts } from "@anypal/model-catalog";
import {
  cliFileResolver,
  cliImageResolver,
} from "./connections/image-resolver";
import { ConnectionService } from "./connections/connection-service";
import { ConnectionStore } from "./connections/connection-store";
import { registerConnections } from "./connections/register-connections";
import { AttachmentService } from "./extensions/attachment-service";
import { AttachmentTextClient } from "./extensions/attachment-text-client";
import { registerAttachmentIpc } from "./extensions/register-attachment-ipc";
import { SkillInstaller } from "./extensions/skill-installer";
import { loadBundledSkills } from "./plugins/bundled-skill-catalog";
import { conversationWorkspace } from "./services/conversation-workspace";
import { HostError } from "./infrastructure/host-error";
import { ExtensionTools } from "./extensions/extension-tools";
import { ApprovalGrants } from "./tools/approval-grants";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { readFile, readdir, open } from "node:fs/promises";
import { readExactFile } from "./infrastructure/read-exact-file";
import { parse } from "yaml";
import {
  app,
  dialog,
  BrowserWindow,
  Menu,
  safeStorage,
  screen,
  shell,
  protocol,
} from "electron";
import { SurfaceService } from "./plugin-surfaces/surface-service";
import {
  ComposerStartJournal,
  type ComposerDraftStartGuard,
} from "./plugin-surfaces/composer-start-journal";
import { marketFetch } from "./plugins/market-fetch";
import { registerDocumentProtocol } from "./plugin-surfaces/document-protocol";
import { registerSurfaces } from "./plugin-surfaces/register-surfaces";
import { registerWebPreview } from "./web-preview/register-web-preview";
import { TerminalService } from "./terminal/terminal-service";
import { registerTerminal } from "./terminal/register-terminal";
import { appIcon } from "./window/app-icon";
import { is } from "@electron-toolkit/utils";
import { registerIpc, registerThemeIpc } from "./ipc/register-ipc";
import { registerAssistantIpc } from "./ipc/register-assistant-ipc";
import { AssistantService } from "./services/assistant-service";
import { AssistantMemoryService } from "./services/assistant-memory-service";
import { completeMemoryModel } from "./services/assistant-memory-model";
import { assistantSource } from "./plugins/embedded/assistants";
import { JsonConversationRepository } from "./infrastructure/json-conversation-repository";
import { JsonProjectRepository } from "./infrastructure/json-project-repository";
import { NodeWorkspaceDirectory } from "./infrastructure/node-workspace-directory";
import { JsonlSessionEventStore } from "./infrastructure/jsonl-session-event-store";
import { ModelProfileRepository } from "./infrastructure/model-profile-repository";
import type { SecretCodec } from "./infrastructure/model-profile-repository";
import { ConversationService } from "./services/conversation-service";
import { isTaskSourcePresentation } from "./services/task-source-presentation";
import { WorkspaceBindingService } from "./services/workspace-binding-service";
import { workspaceBindingsSource } from "./plugins/embedded/workspace-bindings";
import { conversationProviderSource } from "./plugins/embedded/conversations";
import { projectsSource } from "./plugins/embedded/projects";
import { appShellSource, appShellClient } from "./plugins/embedded/app-shell";
import { toolPresentationSource } from "./plugins/embedded/tool-presentation";
import { executorSource, EXECUTOR_OWNER } from "./plugins/embedded/executors";
import { ExecutorCatalogService } from "./services/executor-catalog-service";
import { EXECUTOR_SOURCE_SLOT } from "@anypal/contracts";
import { HistoryIndexClient } from "./infrastructure/history-index-client";
import { ModelCatalogService } from "./services/model-catalog-service";
import { ModelProfileService } from "./services/model-profile-service";
import { AccountStore } from "./vendor-accounts/account-store";
import { AccountService } from "./vendor-accounts/account-service";
import {
  emitAccountEvent,
  registerAccountIpc,
} from "./vendor-accounts/register-account-ipc";
import { RunService } from "./services/run-service";
import { ScheduledWorkspaceService } from "./services/scheduled-workspace-service";
import { gitTaskWorkspaceAllocator } from "./services/git-task-workspace-allocator";
import { SessionEventJournal } from "@anypal/agent-host";
import { ToolRegistry, ToolExecutor } from "@anypal/agent-host";
import { McpOAuth } from "./mcp/mcp-oauth";
import { McpService } from "./mcp/mcp-service";
import { ConnectorService } from "./connectors/connector-service";
import { ConnectorStore } from "./connectors/connector-store";
import { registerConnectorIpc } from "./ipc/register-connector-ipc";
import { ApprovalService } from "./tools/approval-service";
import { ApprovalModeStore } from "./tools/approval-mode";
import { registerToolIpc } from "./ipc/register-tool-ipc";
import { ToolSettingsService } from "./tools/tool-settings-service";
import { HOST_TOOL_PERMISSIONS } from "./tools/host-tool-permissions";
import { ProjectService } from "./projects/project-service";
import { ProjectRemovalService } from "./services/project-removal-service";
import { registerProjectIpc } from "./ipc/register-project-ipc";
import { DesktopWindowService } from "./desktop-windows/desktop-window-service";
import { PluginService } from "./plugins/plugin-service";
import { registerPluginIpc } from "./ipc/register-plugin-ipc";
import { registerPluginUiIpc } from "./ipc/register-plugin-ui-ipc";
import {
  distributionPaths,
  pluginDirectoryArgument,
} from "./plugins/distribution-paths";
import { productPluginRoot } from "./plugins/product-plugin-root";
import { PluginMarket } from "./plugins/plugin-market";
import product from "../../package.json";
import { readJson } from "./infrastructure/atomic-json";
import { PluginRevisionStore } from "./plugins/plugin-revisions";
import { PluginRevisionService } from "./plugins/plugin-revision-service";

import {
  revisionCompiler,
  revisionCompilerPath,
} from "./plugins/revision-compiler";
import { RevisionPreviewRunner } from "./plugins/revision-preview";
import { NotificationStore } from "./notifications/notification-store";
import { NotificationService } from "./notifications/notification-service";
import { NotificationHost } from "./notifications/notification-host";
import { NetworkProxyService } from "./network/network-proxy-service";
import { registerNetworkIpc } from "./ipc/register-network-ipc";
import { inspectPluginPackage } from "./plugins/packages/inspect-package";

async function trustedShippedPlugins(root: string, configFile: string) {
  const config = parse(await readFile(configFile, "utf8"));
  const selected = new Set(
    Object.keys(config?.profiles?.default?.plugins ?? {}),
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
    const { manifest } = await inspectPluginPackage(directory);
    if (selected.has(manifest.id)) paths[manifest.id] = directory;
  }
  return paths;
}

app.setName("PAL");
if (process.platform === "win32") app.setAppUserModelId("ai.pal.desktop");
// PAL's profile root is separate from Electron's Chromium-managed directory.
const paths = profilePaths(
  process.env.PAL_DATA_DIR ||
    process.env.PAL_TEST_DATA ||
    join(app.getPath("home"), ".pal"),
);
for (const directory of [paths.electron, paths.conversations, paths.logs])
  mkdirSync(directory, { recursive: true });
app.setPath("userData", paths.electron);

protocol.registerSchemesAsPrivileged([
  {
    scheme: "pal-sandbox-document",
    privileges: { standard: true, secure: true },
  },
  {
    scheme: "pal-plugin-document",
    privileges: { standard: true, secure: true },
  },
  {
    scheme: "pal-plugin-ui",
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
let accountWindows: AccountWindows | undefined;
let accountSession: ReturnType<UserAccountService["session"]>;
let desktopWindows: DesktopWindowService | undefined;
let desktopShell: DesktopShell | undefined;
let pendingShellArgs: string[] | undefined;
const primaryInstance =
  !!process.env.PAL_TEST_DATA || app.requestSingleInstanceLock();
if (!primaryInstance) {
  app.quit();
}
app.on("second-instance", (_event, args) => {
  if (desktopShell) void desktopShell.command(args).catch(console.warn);
  else pendingShellArgs = args;
});

function createWindow(): BrowserWindow {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const restored = restoredWindow();
  const window = new BrowserWindow({
    width: Math.min(1400, width),
    height: Math.min(900, height),
    ...(restored?.bounds ?? {}),
    minWidth: 560,
    minHeight: 600,
    show: false,
    backgroundColor: "#edf1f6",
    icon: appIcon(),
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#00000000", symbolColor: "#536178", height: 36 },
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Only host-issued guests pass GuestPageHost's will-attach-webview admission.
      webviewTag: true,
    },
  });

  if (restored?.maximized) window.maximize();
  trackWorkspaceWindow(window);
  mainWindows.add(window);
  desktopShell?.attach(window);
  window.once("closed", () => {
    mainWindows.delete(window);
    if (mainWindows.size === 0) desktopWindows?.closeAll();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"));
  }
  return window;
}

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  const startupStages: { stage: string; ms: number }[] = [];
  const startupMark = (stage: string) => {
    if (process.env.PAL_STARTUP_PROFILE === "1")
      startupStages.push({ stage, ms: Math.round(process.uptime() * 1000) });
  };
  startupMark("ready");
  Menu.setApplicationMenu(null);
  const bundledConfig = app.isPackaged
    ? join(process.resourcesPath, "config/default.yml")
    : resolve(__dirname, "../../config/default.yml");
  const shippedPlugins = app.isPackaged
    ? join(process.resourcesPath, "plugins")
    : resolve(__dirname, "../../artifacts/product-plugins");
  let resetPublicCapabilities: (() => void) | undefined;
  let accountNotificationHost: NotificationHost | undefined;
  const userAccounts = new UserAccountService(
    join(paths.accounts, "user-accounts.json"),
    (state) => {
      if (accountSession?.user?.id !== state.user?.id)
        resetPublicCapabilities?.();
      accountSession = state;
      for (const window of mainWindows) {
        if (!window.isDestroyed()) {
          window.webContents.send("user-accounts:changed", state);
        }
      }
      if (!state.user) {
        accountNotificationHost?.suspend();
        desktopWindows?.closeAll();
        for (const window of mainWindows) {
          for (const view of window.contentView.children)
            view.setVisible(false);
        }
        for (const window of BrowserWindow.getAllWindows()) {
          if (!mainWindows.has(window)) window.hide();
        }
      }
      accountWindows?.notify(state);
    },
    Date.now,
    {
      encrypt(value) {
        if (
          !safeStorage.isEncryptionAvailable() ||
          (process.platform === "linux" &&
            safeStorage.getSelectedStorageBackend() === "basic_text")
        )
          throw new Error("系统安全存储不可用");
        return safeStorage.encryptString(value).toString("base64");
      },
      decrypt(value) {
        return safeStorage.decryptString(Buffer.from(value, "base64"));
      },
    },
  );
  await userAccounts.initialize();
  accountSession = userAccounts.session();
  accountWindows = new AccountWindows({
    signedIn: !!accountSession.user,
    workspaceReady: false,
    workspaces: mainWindows,
    createWorkspace: createWindow,
    createLogin: () => {
      const window = createLoginWindow(
        [...mainWindows][0],
        accountSession.setupRequired,
      );
      desktopShell?.attach(window);
      if (!desktopShell) window.on("close", () => app.quit());
      return window;
    },
  });
  installAccountIpcGuard(userAccounts);
  const storage = new StorageUsageService(paths.root);
  for (const action of ["read", "refresh"] as const) {
    ipcMain.handle(`storage:${action}`, (event) => {
      if (
        !mainWindows.has(BrowserWindow.fromWebContents(event.sender)!) ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new Error("Host window required");
      return storage[action]();
    });
  }

  registerUserAccounts(
    userAccounts,
    (contents) =>
      !!accountWindows?.ownsLogin(contents) ||
      [...mainWindows].some((window) => window.webContents === contents),
    (contents) => accountWindows?.closeLogin(contents),
  );
  registerThemeIpc();
  if (process.platform !== "darwin" && !process.env.PAL_TEST_DATA) {
    desktopShell = new DesktopShell({
      dataPath: paths.state,
      window: () => accountWindows!.show(),
      route: (channel, value) => accountWindows!.route(channel, value),
      tasks: () => new JsonConversationRepository(paths.conversations).list(),
    });
    await desktopShell.initialize();
  }
  if (!accountSession.user) {
    const login = accountWindows.show();
    // Let the usable login paint before initializing plugin modules.
    await new Promise<void>((resolve, reject) => {
      login.once("ready-to-show", resolve);
      login.once("closed", resolve);
      login.webContents.once("did-fail-load", (_event, code, description) =>
        reject(new Error(`Login load failed (${code}): ${description}`)),
      );
    });
    if (login.isDestroyed()) return;
    startupMark("login-visible");
  }
  const selectedPluginRoot =
    pluginDirectoryArgument(process.argv) ?? process.env.PAL_PLUGINS_DIR;
  const bundledRoot = await (app.isPackaged || !selectedPluginRoot
    ? productPluginRoot(
        shippedPlugins,
        app.isPackaged ? app.getVersion() : product.version,
      )
    : selectedPluginRoot);
  const sandboxDocuments = new SandboxDocuments();
  startupMark("bundled-prepared");
  // Apply the outbound proxy before workspace/plugin network activity and CLI
  // children. The early login window uses only local assets and account IPC.
  const networkProxy = new NetworkProxyService(
    join(paths.settings, "network-proxy.json"),
  );
  await networkProxy.initialize();
  registerNetworkIpc(networkProxy);
  const notificationStore = new NotificationStore(
    join(paths.state, "system-notifications.json"),
  );
  await notificationStore.initialize();
  const notifications = new NotificationService(notificationStore);
  // Pending decisions belong to the old process and cannot be acted on after restart.
  await notifications.mutate((next) =>
    next.items.forEach((item) => {
      if (item.pending) {
        item.pending = false;
        item.body = "此请求已结束，请打开原对话查看状态。";
      }
    }),
  );
  const projects = new ProjectService(
    new JsonProjectRepository(join(paths.projects, "projects.json")),
    paths.defaultWorkspace,
    new NodeWorkspaceDirectory(),
  );
  await projects.initialize();
  notifications.projectLabel = (id) => projects.get(id).name;
  const eventStore = new JsonlSessionEventStore(paths.events);
  const historyIndex = new HistoryIndexClient(
    join(__dirname, "history-index.worker.cjs"),
    paths.historyIndex,
  );
  const attachmentText = new AttachmentTextClient(
    join(__dirname, "attachment-text.worker.cjs"),
  );
  const attachments = new AttachmentService(
    paths.attachments,
    (metadata, bytes, signal) =>
      attachmentText.extract(metadata, bytes, signal),
  );
  const conversations = new ConversationService(
    new JsonConversationRepository(
      paths.conversations,
      (id) => eventStore.erase(id),
      {
        validate: async (ids) => {
          for (const id of ids) await attachments.get(id);
        },
        remove: (ids) => attachments.remove(ids),
      },
      historyIndex,
    ),
  );
  const workspaceBindings = new WorkspaceBindingService(
    projects,
    conversations,
  );
  conversations.setWorkspaceResourceResolver((projectId, resourceId, path) =>
    workspaceBindings.resolveBinding(projectId, resourceId, path),
  );
  // A new process cannot own an execution stack persisted by its predecessor.
  // Reconcile status only; tool checkpoints retain any uncertain side effects.
  await conversations.interruptActiveRuns();
  const conversationData = conversationProviderSource({
    conversations,
    attachments,
    historyIndex,
    runs: () => runs,
  });
  const credentialCodec: SecretCodec = {
    encrypt(value) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error("当前系统无法安全保存 API 密钥");
      }
      return safeStorage.encryptString(value).toString("base64");
    },
    decrypt(value) {
      return safeStorage.decryptString(Buffer.from(value, "base64"));
    },
  };
  const ssh = new SshService(
    join(paths.accounts, "ssh-connections.json"),
    credentialCodec,
    async (host, fingerprint, previous) => {
      const result = await dialog.showMessageBox({
        type: previous ? "warning" : "question",
        title: previous ? "SSH 主机密钥已改变" : "确认 SSH 主机",
        message: previous
          ? "服务器的身份与之前记录不一致。请核对指纹后再连接。"
          : "首次连接这台服务器，请核对主机密钥指纹。",
        detail:
          host + "\n" + fingerprint + (previous ? "\n原指纹：" + previous : ""),
        buttons: ["取消", "信任并连接"],
        defaultId: 0,
        cancelId: 0,
      });
      return result.response === 1;
    },
  );
  await ssh.initialize();
  const uninstallRemoteTransport = installRemoteWorkspaceTransport(ssh);
  registerSsh(ssh, projects, () =>
    plugins.prepareConfiguration({
      sessionId: "ssh-connect",
      runId: "ssh-connect",
      signal: new AbortController().signal,
    }),
  );
  app.on("before-quit", () => {
    ssh.dispose();
    uninstallRemoteTransport();
  });
  // One catalog instance: a settings refresh also updates the vendor-account
  // metadata that reads the same snapshot.
  const modelCatalog = new ModelCatalogService(
    join(paths.settings, "model-catalog.json"),
  );
  const models = new ModelProfileService(
    new ModelProfileRepository(
      join(paths.settings, "models.json"),
      credentialCodec,
    ),
    modelCatalog,
  );
  models.localEmbeddings = new LocalEmbeddingService(
    join(paths.root, "data", "models", "embeddings"),
  );
  app.once("before-quit", () => models.localEmbeddings?.close());
  const vendorAccounts = new AccountService(
    new AccountStore(
      join(paths.accounts, "vendor-accounts.json"),
      credentialCodec,
    ),
    emitAccountEvent,
    (url) => shell.openExternal(url),
    undefined,
    modelCatalog,
  );
  models.accounts = vendorAccounts;
  registerAccountIpc(vendorAccounts);
  const journal = new SessionEventJournal(eventStore);
  const artifactDirectories = new ArtifactDirectories(
    paths.pluginStorage,
    (context) =>
      conversations.get(
        context.sessionId as import("@anypal/contracts").SessionId,
      ),
  );
  configureResourceArtifacts(paths.pluginStorage, artifactDirectories);
  const assistants: AssistantService = new AssistantService(
    join(paths.root, "data", "assistants"),
    {
      conversations,
      runs: () => runs,
      validateProject: (id) => {
        projects.get(id);
      },
      selection: async () => {
        const profile = (await models.list()).find(
          (item) =>
            item.enabled &&
            item.purpose !== "embedding" &&
            item.connection?.kind !== "agent",
        );
        if (!profile)
          throw new Error(
            "Configure a conversation model before starting an assistant task.",
          );
        const model = profile.defaultModel || profile.models[0];
        if (!model)
          throw new Error("Choose a model before starting an assistant task.");
        return {
          profileId: profile.id,
          model,
          reasoningEffort: modelEfforts(profile, model)[0] ?? "default",
        };
      },
    },
    new AssistantMemoryService(
      join(paths.root, "data", "assistants", "memory"),
      {
        runtimeDirectory: app.isPackaged
          ? join(process.resourcesPath, "memory-runtime")
          : resolve(__dirname, "../../memory-runtime"),
        workspace: (id) => assistants.get(id).workspacePath,
        model: (id, request, settings, signal) =>
          completeMemoryModel(
            models,
            assistants.get(id).selection,
            request,
            settings,
            signal,
          ),
      },
    ),
  );
  await assistants.initialize();
  const registry = new ToolRegistry();
  const plugins: PluginService = new PluginService(
    join(paths.plugins, "plugins.json"),
    paths.pluginStorage,
    registry,
    [],
    {
      profileRoot: paths.root,
      models,
      artifactDirectories,
      embeddedSources: [
        assistantSource(() => assistants, {
          resolve: (reference, context) =>
            executorCatalog.resolve(reference, context),
          conversation: (id) => conversations.get(id),
          capture: async (context) =>
            runs.captureScheduledTarget(context).selection,
        }),
        executorSource(() => executorCatalog),
        conversationData.source,
        workspaceBindingsSource(workspaceBindings),
        toolPresentationSource,
        projectsSource(projects, {
          listOpeners: (id) => plugins.listOpeners(id),
          openProjectWith: (opener, path, id) =>
            plugins.openProjectWith(opener, path, id),
          revealPath: (path) => shell.openPath(path),
          remove: (id) => projectRemoval.remove(id),
        }),
        appShellSource((alias, value) => {
          for (const window of BrowserWindow.getAllWindows()) {
            if (!window.isDestroyed())
              window.webContents.send(`workspace:${alias}-changed`, value);
          }
        }),
      ],
      importChatFile: (path) => attachments.importFile(path),
      // Plugins are discovered from disk, never imported by the host. In a
      // packaged build the same directories are shipped as resources.
      ...distributionPaths(
        app.isPackaged,
        process.resourcesPath,
        __dirname,
        selectedPluginRoot,
        process.env.PAL_DEFAULT_CONFIG ?? bundledConfig,
        bundledRoot,
      ),
      development: !app.isPackaged && !!process.env.PAL_DEV_BRIDGE_DIR,
      bundledSkills: await loadBundledSkills(
        app.isPackaged
          ? join(process.resourcesPath, "skills")
          : resolve(__dirname, "../../skills"),
      ),
      skillDirectories: [join(homedir(), ".agents", "skills"), paths.skills],
      skillWorkspaces: async () => {
        const workspaces = await Promise.all(
          (await conversations.list("independent")).map((item) =>
            conversationWorkspace(
              projects,
              conversations,
              "independent",
              item.id,
            ).catch((cause) => {
              if (
                cause instanceof HostError &&
                ["NOT_FOUND", "INVALID_STATE"].includes(cause.code)
              )
                return undefined;
              throw cause;
            }),
          ),
        );
        return workspaces.flatMap((item) =>
          item?.path && item.sessionId
            ? [
                {
                  projectId: item.projectId,
                  sessionId: item.sessionId,
                  path: item.path,
                },
              ]
            : [],
        );
      },
      configurationWorkspace: async (projectId, sessionId) =>
        (
          await conversationWorkspace(
            projects,
            conversations,
            projectId,
            sessionId,
          )
        ).path,
      configurationScopeCommitted: async (projectId, sessionId) => {
        if (projectId === "independent" && sessionId)
          await conversations.update(
            sessionId as import("@anypal/contracts").SessionId,
            {},
          );
      },
      trustedBundled: app.isPackaged
        ? await trustedShippedPlugins(
            bundledRoot,
            join(process.resourcesPath, "config/default.yml"),
          )
        : process.env.PAL_TRUSTED_CORE_PLUGINS_DIR || !selectedPluginRoot
          ? await trustedShippedPlugins(
              process.env.PAL_TRUSTED_CORE_PLUGINS_DIR
                ? resolve(process.env.PAL_TRUSTED_CORE_PLUGINS_DIR)
                : bundledRoot,
              process.env.PAL_DEFAULT_CONFIG ??
                resolve(__dirname, "../../config/default.yml"),
            )
          : {},
      // Which plugins exist and which are on is a configuration question, not
      // a code one, so it is answered by these layers rather than an import.
      globalComposition: join(paths.settings, "config.yml"),
      ...(process.env.PAL_CONFIG
        ? { overlayComposition: resolve(process.env.PAL_CONFIG) }
        : {}),
      projects: () =>
        [...projects.snapshot().items, projects.get("independent")].map(
          (item) => ({ id: item.id, path: item.path }),
        ),
    },
  );
  const toolSettings = new ToolSettingsService(registry, plugins.config);
  await toolSettings.initialize();
  resetPublicCapabilities = () => plugins.publicCapabilities.reset();
  plugins.notifications = notifications;
  desktopWindows = new DesktopWindowService();
  plugins.desktopWindows = desktopWindows;
  const market = new PluginMarket(
    paths.pluginMarket,
    plugins,
    app.isPackaged ? app.getVersion() : product.version,
    {
      defaults: app.isPackaged
        ? join(process.resourcesPath, "market-source.json")
        : resolve(__dirname, "../../core/market-source.json"),
      request: marketFetch,
    },
  );
  await market.initialize();
  const executorCatalog = new ExecutorCatalogService({
    sources: (context) =>
      plugins.dataSlot(EXECUTOR_OWNER, EXECUTOR_SOURCE_SLOT, context),
    invoke: (source, operation, input, context) =>
      plugins.invokeDataSlot(
        EXECUTOR_OWNER,
        EXECUTOR_SOURCE_SLOT,
        source,
        operation,
        input,
        context,
      ),
  });
  await plugins.initialize(() => market.applyPending());
  startupMark("plugins-initialized");
  plugins.onUiChanged(() => {
    const obsolete = notifications
      .snapshot()
      .items.filter(
        (item) =>
          item.pending &&
          item.source !== "system" &&
          !plugins
            .list(item.projectId ?? "")
            .plugins.some(
              (plugin) =>
                plugin.manifest.id === item.source &&
                plugin.effectiveEnabled &&
                plugin.state === "active",
            ),
      );
    if (obsolete.length)
      void notifications
        .mutate((next) => {
          for (const item of next.items)
            if (obsolete.some((old) => old.id === item.id)) {
              item.pending = false;
              item.body = "此请求已结束或来源插件已停用。";
            }
        })
        .catch((error) =>
          console.warn("Notification source cleanup failed", error),
        );
  });

  plugins.attachmentBytes = async (id, context) => {
    context.signal.throwIfAborted();
    const conversation = await conversations.get(
      context.sessionId as import("@anypal/contracts").SessionId,
    );
    if (
      !context.projectId ||
      conversation?.deletedAt ||
      conversation?.projectId !== context.projectId ||
      !conversation.messages.some((message) =>
        message.attachments?.some((file) => file.id === id),
      )
    )
      throw new Error("RESOURCE_ATTACHMENT_OUTSIDE_CONVERSATION");
    const file = await attachments.get(id);
    if (file.size > 25 * 1024 * 1024)
      throw new Error("RESOURCE_ATTACHMENT_INVALID");
    const handle = await open(file.path, "r");
    let bytes: Buffer;
    try {
      bytes = await readExactFile(
        handle,
        file.size,
        "RESOURCE_ATTACHMENT_CHANGED",
      );
    } finally {
      await handle.close();
    }
    context.signal.throwIfAborted();
    return bytes;
  };
  plugins.setCleanupPending(
    (await conversations.pendingPluginCleanups()).flatMap(
      (event) => event.owners,
    ),
  );
  const installer = new SkillInstaller(paths.skills, plugins, attachments);
  registerAttachmentIpc(attachments);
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
      revisionCompilerPath(app.isPackaged, process.resourcesPath, __dirname),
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
          title: "PAL · 可信插件预览 / Trusted plugin preview",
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

  registerPluginIpc(plugins, projects, installer, revisions, market);
  const approvalGrants = new ApprovalGrants(
    join(paths.settings, "tool-approvals.json"),
    registry,
  );
  await approvalGrants.initialize();
  const approvalMode = new ApprovalModeStore(
    join(paths.settings, "approval-mode.json"),
  );
  await approvalMode.initialize();
  const readOnlyPermissions = new Set([
    "pal.fs.read",
    "pal.storage.read",
    "pal.history.read",
  ]);
  const approvals = new ApprovalService(
    approvalGrants,
    approvalMode,
    (call) => {
      const tool = registry.get(call.name);
      return (
        !!tool &&
        tool.contribution.definition.requiredPermissions.length > 0 &&
        tool.contribution.definition.requiredPermissions.every((permission) =>
          readOnlyPermissions.has(permission),
        )
      );
    },
  );
  const connections = new ConnectionService(
    new ConnectionStore(join(paths.accounts, "connections")),
    (url) => shell.openExternal(url),
  );
  connections.approve = (input, context) =>
    approvals.request(
      { id: crypto.randomUUID(), name: "cli.external-action", input },
      context,
      "CLI 操作确认",
    );
  connections.approvalMode = () => approvals.mode();
  connections.image = cliImageResolver(attachments);
  connections.file = cliFileResolver(attachments);
  plugins.connectionTasks = {
    list: () => connections.taskConnections(),
    run: (input, context, owner) =>
      connections.runTask(input, context, plugins.attachmentBytes, owner),
  };
  models.connections = connections;
  registerConnections(connections);
  app.on("before-quit", () => connections.close());
  const mcp = new McpService(
    registry,
    plugins.config,
    new McpOAuth(
      join(paths.accounts, "mcp-oauth.json"),
      credentialCodec,
      (url) => shell.openExternal(url),
    ),
  );
  const connectors = new ConnectorService(
    new ConnectorStore(
      join(paths.accounts, "connectors.json"),
      credentialCodec,
    ),
    mcp,
    plugins.config,
    registry,
    {
      sources: () => plugins.packageCandidates(),
      source: (id) => plugins.contributionSource(id),
      available: (id, scope) => plugins.contributionAvailable(id, scope),
    },
  );
  await connectors.initialize();
  registerConnectorIpc(connectors);
  plugins.configurationReady = () => mcp.refreshConfiguration();
  connections.mcpServers = (context) =>
    connectors.runtimeMcpServers({
      projectId: context.projectId ?? null,
      sessionId: context.sessionId,
    });
  // Restore saved connections without delaying the first window on unavailable servers.
  void mcp
    .initialize()
    .catch(() => console.warn("MCP startup restoration failed"));
  new ExtensionTools(
    installer,
    attachments,
    plugins,
    mcp,
    conversations,
  ).register(registry);
  plugins.sandboxDocuments = (_owner, input, context) =>
    sandboxDocuments.preview(input, context);
  const executor = new ToolExecutor(
    registry,
    (call, context) =>
      approvals.request(
        call,
        context,
        registry.get(call.name)?.contribution.definition.title,
      ),
    HOST_TOOL_PERMISSIONS,
  );
  registerToolIpc(mcp, approvals, toolSettings);
  const composerStartGuard: ComposerDraftStartGuard = (
    event,
    binding,
    projectId,
    workbenchId,
    execute,
  ) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent || event.senderFrame !== event.sender.mainFrame)
      throw new Error("Host renderer required");
    return surfaces.startComposerDraft(
      parent,
      binding,
      projectId,
      workbenchId,
      execute,
    );
  };
  let webPages: ReturnType<typeof registerWebPreview>;
  const requestUi = registerPluginUiIpc(
    plugins,
    projects,
    conversations,
    approvals,
    executor,
    composerStartGuard,
    () => webPages,
    sandboxDocuments,
  );
  const surfaces = new SurfaceService(
    plugins,
    conversations,
    requestUi,
    (id) => {
      projects.get(id);
    },
    attachments,
    new ComposerStartJournal(join(paths.state, "composer-start-journal.json")),
    async () =>
      (await models.list()).filter(
        (profile) => profile.purpose !== "embedding",
      ),
  );
  const notificationHost = (accountNotificationHost = new NotificationHost(
    notifications,
    async (window, notice) => {
      let target = notice.target!;
      if (notice.projectId) projects.get(notice.projectId);
      if (target.type !== "settings") {
        const conversation = await conversations.get(
          target.sessionId as import("@anypal/contracts").SessionId,
        );
        if (
          !conversation ||
          conversation.deletedAt ||
          conversation.projectId !== notice.projectId
        )
          throw Error("原对话或项目已不可用");
      }
      if (target.type === "file") {
        const descriptor = plugins
          .uiList(notice.projectId!)
          .find(
            (item) => item.slot === "pal.ui.panel" && item.accepts === "file",
          );
        if (!descriptor) throw Error("没有可用的文件浏览器");
        target = {
          type: "panel",
          id: descriptor.id,
          resource: JSON.stringify({ path: target.path }),
          sessionId: target.sessionId,
        };
      } else if (target.type === "panel") {
        if (!notice.projectId) throw Error("Panel project required");
        const panelId = target.id;
        const descriptor = plugins
          .uiList(notice.projectId)
          .find(
            (item) =>
              item.id === panelId &&
              item.owner === notice.source &&
              item.slot === "pal.ui.panel",
          );
        if (!descriptor) throw Error("插件面板已不可用");
      }
      window.webContents.send("notifications:navigate", {
        projectId: notice.projectId,
        target,
      });
    },
    is.dev ? process.env.ELECTRON_RENDERER_URL : undefined,
    () => !!userAccounts.session().user,
  ));
  notificationHost.register();
  notifications.isViewed = (input, projectId) =>
    !!projectId &&
    input.target?.type === "conversation" &&
    notificationHost.isViewingConversation(projectId, input.target.sessionId);
  surfaces.onMounted = (window) => notificationHost.raise(window);
  approvals.onPending = (request, context) => {
    void notifications
      .publish(
        "system",
        "PAL",
        {
          key: `approval:${request.id}`,
          title: "需要你的确认",
          body: request.title,
          level: "warning",
          pending: true,
          target: { type: "conversation", sessionId: context.sessionId },
        },
        context.projectId,
      )
      .catch((error) => console.warn("Approval notification failed", error));
  };
  approvals.onSettled = (id, context) => {
    void notifications
      .settle("system", `approval:${id}`, context.projectId)
      .catch((error) => console.warn("Notification settlement failed", error));
  };
  registerSurfaces(surfaces);
  const runtimeWorkspace = async (projectId: string, sessionId: string) => {
    await assistants.prepareWorkspace(sessionId);
    const workspace = await conversationWorkspace(
      projects,
      conversations,
      projectId,
      sessionId,
    );
    if (workspace.source === "task" && !workspace.path)
      throw new Error(
        "Task workspace was released; this conversation cannot run again",
      );
    return (
      workspace.path ??
      projects.ensureWorkspace(
        projectId,
        await conversations.workspaceSession(sessionId, projectId),
      )
    );
  };
  conversations.onCreated((conversation) => {
    void runtimeWorkspace(conversation.projectId, conversation.id)
      .then((workspacePath) =>
        plugins.sessionCreated({
          projectId: conversation.projectId,
          sessionId: conversation.id,
          runId: `session-created:${conversation.id}`,
          ...(workspacePath ? { workspacePath } : {}),
          signal: new AbortController().signal,
        }),
      )
      .catch((error) =>
        console.warn("Session hook notification failed", error),
      );
  });
  const terminals = new TerminalService(surfaces, plugins, runtimeWorkspace);
  workspaceBindings.setTerminalGuard((sessionId) =>
    terminals.hasSessionBinding(sessionId),
  );
  registerTerminal(terminals);
  registerDocumentProtocol(plugins);
  webPages = registerWebPreview(surfaces, attachments);
  plugins.webPages = (owner, command, context) =>
    webPages.execute(owner, command, context);
  plugins.panels = (owner, id, resource, context, close) =>
    close
      ? surfaces.closePluginPanel(owner, context, id, resource)
      : surfaces.openPluginPanel(owner, context, id, resource);
  let closing = false;
  let closed = false;
  app.on("before-quit", (event) => {
    if (closed) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    runs.cancelAll();
    desktopWindows?.dispose();
    surfaces.disposeAll();
    terminals.dispose();
    approvals.close();
    void Promise.allSettled([
      previewRunner.close(),
      runs.closeObservationReplay(),
      mcp.close(),
      plugins.close(),
      historyIndex.close(),
      attachmentText.close(),
    ]).finally(() => {
      closed = true;
      app.quit();
    });
  });
  const runs: RunService = new RunService(
    conversations,
    models,
    journal,
    (event) => {
      conversationData.publishRunEvent(event);
      void assistants
        .onRunEvent(event)
        .catch((error) =>
          console.warn("Assistant result delivery failed", error),
        );
      if (
        ["run.completed", "run.failed", "run.cancelled"].includes(event.type)
      ) {
        void (async () => {
          const conversation = await conversations.get(event.sessionId);
          if (
            conversation?.assistant &&
            conversation.projectId !== "independent" &&
            !projects
              .snapshot()
              .items.some((project) => project.id === conversation.projectId)
          )
            await conversations.detachAssistantProject(conversation.projectId);
        })().catch((error) =>
          console.warn("Assistant project release failed", error),
        );
      }
      if (event.type === "run.failed") {
        void conversations
          .get(event.sessionId)
          .then((conversation) => {
            if (!conversation || conversation.deletedAt) return;
            if (
              notificationHost.isViewingConversation(
                conversation.projectId,
                event.sessionId,
              )
            )
              return;
            return notifications.publish(
              "system",
              "PAL",
              {
                key: `run:${event.runId}`,
                title: "对话运行失败",
                body: conversation.title,
                level: "error",
                target: { type: "conversation", sessionId: event.sessionId },
              },
              conversation.projectId,
            );
          })
          .catch((error) => console.warn("Run notification failed", error));
      }
      desktopWindows?.onRunEvent(event);
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !desktopWindows?.owns(window))
          window.webContents.send("runs:event", event);
      }
    },
    undefined,
    executor,
    runtimeWorkspace,
    attachments,
    async (request) => {
      const conversation = await conversations.get(
        request.sessionId as import("@anypal/contracts").SessionId,
      );
      return plugins.collectContext({
        ...request,
        ...(conversation?.assistant
          ? { assistantId: conversation.assistant.id }
          : {}),
      });
    },
    async (request) => {
      const conversation = await conversations.get(
        request.sessionId as import("@anypal/contracts").SessionId,
      );
      return plugins.collectPromptSections({
        ...request,
        ...(conversation?.assistant
          ? { assistantId: conversation.assistant.id }
          : {}),
      });
    },
    async (event, generate, signal) => {
      const conversation = await conversations.get(
        event.sessionId as import("@anypal/contracts").SessionId,
      );
      return plugins.observeRun(
        {
          ...event,
          ...(conversation?.assistant
            ? { assistantId: conversation.assistant.id }
            : {}),
        },
        generate,
        signal,
      );
    },
    {
      owners: () => plugins.sessionCleanupOwners(),
      setPending: (owners) => plugins.setCleanupPending(owners),
      deliver: (owner, event, signal) =>
        plugins.cleanupSession(owner, event, signal),
    },
    plugins.createAgent,
    (context) => plugins.beginRunChanges(context),
    (owner, projectId) => plugins.canDelegate(owner, projectId),
    (owner, projectId) =>
      plugins.canSchedule(owner, projectId) &&
      plugins.canDelegate(owner, projectId),
    {
      beforePrompt: (request) => plugins.beforePrompt(request),
      runFinished: (event) => plugins.runFinished(event),
    },
  );
  runs.setWorkspacePreparation({
    plan: (context) => plugins.workspacePreparationPlan(context),
    prepare: (id, context, report) =>
      plugins.prepareWorkspace(id, context, report),
    bind: (projectId, sessionId, resource) =>
      workspaceBindings.bind(projectId, sessionId, resource),
  });
  plugins.delegation = runs.delegation;
  runs.assistantExecutor = (id) => assistants.get(id).executor;
  assistants.startTimer();
  app.once("before-quit", () => {
    void assistants.dispose();
  });
  runs.resolveExecutor = (reference, context) =>
    executorCatalog.resolve(reference, context);
  runs.executorAvailable = (reference, context) =>
    executorCatalog.available(reference, context);
  registerIpc(
    conversations,
    models,
    runs,
    projects,
    attachments,
    appShellClient(plugins),
    composerStartGuard,
  );
  registerAssistantIpc(appShellClient(plugins));
  plugins.scheduledWorkspaceAllocator = gitTaskWorkspaceAllocator(
    paths.taskWorktrees,
    (projectId) => projects.workspacePath(projectId),
  );
  const scheduledWorkspaces = new ScheduledWorkspaceService(
    conversations,
    () => plugins.scheduledWorkspaceAllocator,
    (sessionId) => runs.isSessionBusy(sessionId),
  );
  plugins.scheduling = {
    options: async (projectId) => {
      projects.get(projectId);
      return {
        isolatedWorkspaces: await scheduledWorkspaces.available(projectId),
        projects: projects
          .snapshot()
          .items.map((item) => ({ id: item.id, name: item.name })),
        conversations: (await conversations.list(projectId))
          .filter((item) => !item.archived)
          .slice(0, 200)
          .map((item) => ({ id: item.id, title: item.title })),
        models: await Promise.all(
          (await models.list())
            .filter((item) => item.enabled && item.purpose !== "embedding")
            .map(async (item) => ({
              profileId: item.id,
              name: item.name,
              models: [...new Set([item.defaultModel, ...item.models])].filter(
                Boolean,
              ),
              efforts: Object.fromEntries(
                item.models.map((model) => [model, modelEfforts(item, model)]),
              ),
            })),
        ),
      };
    },
    target: async (projectId, sessionId, selection, authorizationProjectId) => {
      projects.get(projectId);
      if (authorizationProjectId !== undefined)
        projects.get(authorizationProjectId);
      const parsed = (await import("./ipc/schemas")).startRunSchema.parse({
        projectId,
        sessionId: sessionId || "00000000-0000-4000-8000-000000000000",
        selection,
        content: "Schedule target validation",
      });
      const conversation = sessionId
        ? await conversations.get(
            parsed.sessionId as import("@anypal/contracts").SessionId,
          )
        : null;
      if (
        sessionId &&
        (!conversation ||
          conversation.deletedAt ||
          conversation.archived ||
          conversation.projectId !== projectId)
      )
        throw new Error("Scheduled conversation is unavailable");
      const profile = (await models.list()).find(
        (item) =>
          item.id === parsed.selection.profileId &&
          item.enabled &&
          item.purpose !== "embedding",
      );
      if (
        !profile ||
        ![profile.defaultModel, ...profile.models].includes(
          parsed.selection.model,
        )
      )
        throw new Error("Scheduled model is unavailable");
      if (
        !modelEfforts(profile, parsed.selection.model).includes(
          parsed.selection.reasoningEffort,
        )
      )
        throw new Error("Scheduled reasoning effort is unavailable");
      return {
        projectId,
        sessionId: conversation?.id ?? "",
        selection: parsed.selection,
        ...(projectId === "independent" && authorizationProjectId
          ? { authorizationProjectId }
          : {}),
      };
    },
    prepare: async (target, title, fresh, source) => {
      target = structuredClone(target);
      source = source ? structuredClone(source) : undefined;
      const validated = await plugins.scheduling!.target!(
        target.projectId,
        fresh ? "" : target.sessionId,
        target.selection,
        target.authorizationProjectId,
      );
      if (
        source &&
        (typeof source.owner !== "string" ||
          !source.owner ||
          typeof source.taskId !== "string" ||
          !source.taskId ||
          source.taskId.length > 200 ||
          typeof source.workbenchId !== "string" ||
          !source.workbenchId ||
          source.workbenchId.length > 200)
      )
        throw new Error("Invalid scheduled conversation source");
      if (
        source?.workspace !== undefined &&
        source.workspace !== "git-worktree"
      )
        throw new Error("Invalid task workspace request");
      if (
        source?.baseCommit !== undefined &&
        (source.workspace !== "git-worktree" ||
          !/^[0-9a-f]{40,64}$/i.test(source.baseCommit))
      )
        throw new Error("Invalid task base commit");
      if (
        source?.conversationMode !== undefined &&
        source.conversationMode !== "native"
      )
        throw new Error("Invalid task conversation mode");
      if (
        source?.presentation !== undefined &&
        !isTaskSourcePresentation(source.presentation)
      )
        throw new Error("Invalid task conversation presentation");
      if (
        source?.workspace &&
        source.checkout !== "branch" &&
        source.checkout !== "detached"
      )
        throw new Error("Explicit worktree checkout mode is required");
      if (
        source?.includeLocalChanges !== undefined &&
        (source.workspace !== "git-worktree" ||
          typeof source.includeLocalChanges !== "boolean")
      )
        throw new Error("Invalid local changes request");
      const workspace = source?.workspace
        ? await scheduledWorkspaces.resolve(target.projectId, source)
        : undefined;
      if (
        workspace &&
        workspace.path === projects.workspacePath(target.projectId)
      )
        throw new Error("Task worktree cannot be the shared project directory");
      const markSource = async (id: import("@anypal/contracts").SessionId) => {
        if (!source?.owner) return;
        const current = await conversations.get(id);
        if (
          validated.sessionId &&
          (current?.scheduledSource?.owner !== source.owner ||
            current.scheduledSource.taskId !== source.taskId ||
            current.scheduledSource.workbenchId !== source.workbenchId ||
            current.scheduledSource.projectId !==
              (target.authorizationProjectId ?? target.projectId))
        )
          throw new Error("Scheduled conversation is not owned by this task");
        const retainedWorkspace =
          workspace ?? current?.scheduledSource?.workspace;
        await runs.bindScheduledSource(id, {
          owner: source.owner,
          taskId: source.taskId,
          workbenchId: source.workbenchId,
          projectId: target.authorizationProjectId ?? target.projectId,
          ...(retainedWorkspace ? { workspace: retainedWorkspace } : {}),
          ...(source.baseCommit ? { baseCommit: source.baseCommit } : {}),
          ...(source.conversationMode
            ? { conversationMode: source.conversationMode }
            : {}),
          ...(source.presentation
            ? {
                presentation: {
                  ...source.presentation,
                  label: source.presentation.label.trim(),
                },
              }
            : {}),
        });
      };
      if (validated.sessionId) {
        await markSource(
          validated.sessionId as import("@anypal/contracts").SessionId,
        );
        return validated;
      }
      const conversation = await conversations.create(target.projectId);
      if (!workspace)
        await projects.ensureWorkspace(target.projectId, conversation.id);
      await conversations.update(conversation.id, {
        title: title.trim().slice(0, 120) || "定时任务",
      });
      await markSource(conversation.id);
      return { ...validated, sessionId: conversation.id };
    },
    workspace: (owner, target) => runs.scheduledTaskWorkspace(owner, target),
    archiveWorkspace: async (owner, target) => {
      const workspace = await runs.scheduledTaskWorkspace(owner, target);
      const conversation = await conversations.get(
        target.sessionId as import("@anypal/contracts").SessionId,
      );
      const source = conversation?.scheduledSource;
      if (
        !workspace ||
        !source ||
        source.owner !== owner ||
        source.projectId !== target.projectId
      )
        throw new Error(
          "Task workspace is not owned by this plugin and project",
        );
      return scheduledWorkspaces.archive(target.projectId, {
        projectId: target.projectId,
        owner,
        taskId: source.taskId,
        workbenchId: source.workbenchId,
      });
    },
    workspaceStatus: async (owner, target) => {
      const workspace = await runs.scheduledTaskWorkspace(owner, target);
      const source = (
        await conversations.get(
          target.sessionId as import("@anypal/contracts").SessionId,
        )
      )?.scheduledSource;
      if (
        !workspace ||
        !source ||
        source.owner !== owner ||
        source.projectId !== target.projectId
      )
        throw new Error(
          "Task workspace is not owned by this plugin and project",
        );
      return scheduledWorkspaces.manage(
        target.projectId,
        {
          projectId: target.projectId,
          owner,
          taskId: source.taskId,
          workbenchId: source.workbenchId,
        },
        workspace,
      ) as Promise<{
        head: string;
        branch?: string;
        changes: string;
        dirty: boolean;
      }>;
    },
    createWorkspaceBranch: async (owner, target, name) => {
      const workspace = await runs.scheduledTaskWorkspace(owner, target);
      const source = (
        await conversations.get(
          target.sessionId as import("@anypal/contracts").SessionId,
        )
      )?.scheduledSource;
      if (
        !workspace ||
        !source ||
        source.owner !== owner ||
        source.projectId !== target.projectId
      )
        throw new Error(
          "Task workspace is not owned by this plugin and project",
        );
      return scheduledWorkspaces.manage(
        target.projectId,
        {
          projectId: target.projectId,
          owner,
          taskId: source.taskId,
          workbenchId: source.workbenchId,
        },
        workspace,
        name,
      ) as Promise<import("@anypal/contracts").ScheduledTaskWorkspace>;
    },
    inspect: (target, runId, owner) =>
      runs.inspectScheduledTarget(target, runId, owner),
    startRole: (owner, target, role, prompt, signal, options) =>
      runs.startScheduledRole(owner, target, role, prompt, signal, options),
    continueRole: (owner, target, previousRunId, prompt, signal) =>
      runs.continueScheduledRole(owner, target, previousRunId, prompt, signal),
    stop: (owner, target, runId) => runs.stopScheduledRun(owner, target, runId),
    result: (owner, target, runId) =>
      runs.scheduledRunResult(owner, target, runId),
    snapshot: (owner, target, runId) =>
      runs.scheduledRunSnapshot(owner, target, runId),
    capture: async (context) => runs.captureScheduledTarget(context),
    start: async (owner, target, prompt, signal) => {
      target = structuredClone(target);
      signal.throwIfAborted();
      await runs.scheduledTaskWorkspace(owner, target);
      const input = (await import("./ipc/schemas")).startRunSchema.parse({
        ...target,
        content: prompt,
      });
      const conversation = await conversations.get(
        input.sessionId as import("@anypal/contracts").SessionId,
      );
      if (
        !conversation ||
        conversation.deletedAt ||
        conversation.archived ||
        conversation.projectId !== input.projectId
      )
        throw new Error("Scheduled conversation is unavailable");
      if (conversation.delegateExecution)
        throw new Error(
          "Use the host conversation input path to follow up on a role task",
        );
      signal.throwIfAborted();
      return runs.start({
        ...input,
        sessionId: input.sessionId as import("@anypal/contracts").SessionId,
      });
    },
  };

  runs.observationSchedule = (items) => plugins.observationSchedule(items);
  plugins.setCleanupProcessor(() => runs.processSessionCleanups());
  await runs
    .startSessionCleanupReplay()
    .catch((error) =>
      console.warn("[Session cleanup replay initialization]", error),
    );
  await runs
    .initializeObservationReplay(join(paths.state, "plugin-observations.json"))
    .catch((error) => {
      console.warn("[Observation replay initialization]", error);
    });
  const projectRemoval = new ProjectRemovalService(projects, {
    forgetProject: async (id) => {
      await conversations.detachAssistantProject(id);
      await plugins.forgetProject(id);
    },
  });
  await projectRemoval.replayPending();
  registerProjectIpc(appShellClient(plugins));
  const updates = new AppUpdateService({
    currentVersion: app.getVersion(),
    directory: paths.updates,
    automatic:
      app.isPackaged && process.platform === "win32" && process.arch === "x64",
    canInstall: await installedWindowsApplication(app.isPackaged),
    request: marketFetch,
    busy: () => runs.hasUnsettledWork(),
    warnings: async (release) =>
      plugins.list("").plugins.flatMap((plugin) => {
        if (!plugin.effectiveEnabled && plugin.state !== "active") return [];
        if (
          plugin.origin === "bundled" &&
          release.bundledPlugins.some((item) => item.id === plugin.manifest.id)
        )
          return [];
        return Object.entries(requiredHostCapabilities(plugin.manifest))
          .filter(
            ([capability, version]) =>
              (release.capabilities[capability] ?? 0) < version,
          )
          .map(([capability]) => `${plugin.manifest.id}: ${capability}`);
      }),
    install: async (installer, asset) => {
      const resume = runs.suspendForUpdate();
      try {
        if (await runs.hasUnsettledWork())
          throw new Error("Tasks are still running");
        await prepareWindowsUpdate(
          paths.updates,
          installer,
          asset,
          updates.snapshot().release!.version,
        );
        setTimeout(() => app.quit(), 150);
      } catch (error) {
        resume();
        throw error;
      }
    },
  });
  registerAppUpdates(updates);
  await updates.initialize();
  startupMark("services-initialized");
  if (process.env.PAL_STARTUP_PROFILE === "1")
    console.info("[pal.startup]", JSON.stringify(startupStages));
  accountWindows.ready();
  updates.start();
  app.once("before-quit", () => updates.stop());
  if (desktopShell)
    void desktopShell
      .command(pendingShellArgs ?? process.argv)
      .catch(console.warn);
  if (!app.isPackaged && process.env.PAL_DEV_BRIDGE_DIR) {
    const closeBridge = await startDevelopmentBridge({
      directory: process.env.PAL_DEV_BRIDGE_DIR,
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
    app.once("before-quit", () => {
      void closeBridge();
    });
  }
  market.start();
  app.once("before-quit", () => market.stop());

  app.on("activate", () => {
    accountWindows?.show();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
