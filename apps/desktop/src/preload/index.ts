import { unwrapToolSlotReply } from "../shared/tool-slot-transport";
import { unwrapHostPanelReply } from "../shared/host-panel-transport";
import { contextBridge, ipcRenderer } from "electron";
import type {
  DesktopApi,
  DiscoverModelsInput,
  RunEvent,
  RunId,
  SaveModelProfileInput,
  SessionId,
  StartRunInput,
  VendorLoginEvent,
} from "@anypal/contracts";

let pendingShellNavigation:
  | Parameters<Parameters<DesktopApi["notifications"]["onNavigate"]>[0]>[0]
  | undefined;
let shellNavigationListener:
  | Parameters<DesktopApi["notifications"]["onNavigate"]>[0]
  | undefined;
ipcRenderer.on("desktop-shell:navigate", (_event, value) => {
  if (shellNavigationListener) shellNavigationListener(value);
  else pendingShellNavigation = value;
});
const api: DesktopApi = {
  assistants: {
    list: () => ipcRenderer.invoke("assistants:list", {}),
    create: (input) => ipcRenderer.invoke("assistants:create", input),
    update: (input) => ipcRenderer.invoke("assistants:update", input),
    remove: (id) => ipcRenderer.invoke("assistants:remove", { id }),
    open: (id, options) =>
      ipcRenderer.invoke("assistants:open", { id, ...options }),
    conversations: (id) =>
      ipcRenderer.invoke("assistants:conversations", { id }),
    tasks: (id) => ipcRenderer.invoke("assistants:tasks", { id }),
    startTask: (input) => ipcRenderer.invoke("assistants:startTask", input),
    cancelTask: (id) => ipcRenderer.invoke("assistants:cancelTask", { id }),
    memory: {
      request: (id, operation, input) =>
        ipcRenderer.invoke("assistants:memoryRequest", {
          id,
          operation,
          input,
        }),
      list: (id) => ipcRenderer.invoke("assistants:memoryList", { id }),
      save: (id, input) =>
        ipcRenderer.invoke("assistants:memorySave", { id, input }),
      remove: (id, entryId) =>
        ipcRenderer.invoke("assistants:memoryRemove", { id, entryId }),
    },
    onChanged: (listener) => {
      const changed = () => listener();
      ipcRenderer.on("workspace:assistants-changed", changed);
      return () =>
        ipcRenderer.removeListener("workspace:assistants-changed", changed);
    },
  },
  storage: {
    read: () => ipcRenderer.invoke("storage:read"),
    refresh: () => ipcRenderer.invoke("storage:refresh"),
  },
  connectors: {
    catalog: (scope) => ipcRenderer.invoke("connectors:catalog", scope),
    list: (scope) => ipcRenderer.invoke("connectors:list", scope),
    create: (input) => ipcRenderer.invoke("connectors:create", input),
    update: (input) => ipcRenderer.invoke("connectors:update", input),
    connect: (id, scope) =>
      ipcRenderer.invoke("connectors:connect", { id, scope }),
    disconnect: (id, scope) =>
      ipcRenderer.invoke("connectors:disconnect", { id, scope }),
    login: (id, scope) => ipcRenderer.invoke("connectors:login", { id, scope }),
    cancelLogin: (id) => ipcRenderer.invoke("connectors:cancelLogin", id),
    logout: (id) => ipcRenderer.invoke("connectors:logout", id),
    remove: (id) => ipcRenderer.invoke("connectors:remove", id),
    setEnabled: (id, enabled, scope) =>
      ipcRenderer.invoke("connectors:set-enabled", { id, enabled, scope }),
  },
  executors: {
    list: (projectId) => ipcRenderer.invoke("executors:list", { projectId }),
  },
  browserGuests: {
    attach: (id, contents) =>
      ipcRenderer.invoke("browser:guest-attach", { id, contents }),
    list: () => ipcRenderer.invoke("browser:guests"),
    onChanged: (listener) => {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: import("@anypal/contracts").BrowserGuestSnapshot,
      ) => listener(value);
      ipcRenderer.on("browser:guests-changed", receive);
      return () => {
        ipcRenderer.removeListener("browser:guests-changed", receive);
      };
    },
  },
  publicHost: {
    list: () => ipcRenderer.invoke("public:list"),
    respond: (id, value) => ipcRenderer.invoke("public:respond", { id, value }),
    action: (id, action) => ipcRenderer.invoke("public:action", { id, action }),
    tasks: () => ipcRenderer.invoke("public:tasks"),
    taskResult: (id) => ipcRenderer.invoke("public:task-result", id),
    cancelTask: (id) => ipcRenderer.invoke("public:task-cancel", id),
    dismissTask: (id) => ipcRenderer.invoke("public:task-dismiss", id),
    onChanged(listener) {
      const changed = () => listener();
      ipcRenderer.on("public:changed", changed);
      ipcRenderer.on("plugins:ui-changed", changed);
      return () => {
        ipcRenderer.removeListener("public:changed", changed);
        ipcRenderer.removeListener("plugins:ui-changed", changed);
      };
    },
  },
  userAccounts: {
    closeLogin: () => ipcRenderer.invoke("user-accounts:close-login"),
    chooseAvatar: () => ipcRenderer.invoke("user-accounts:choose-avatar"),
    removeAvatar: () => ipcRenderer.invoke("user-accounts:remove-avatar"),
    session: () => ipcRenderer.invoke("user-accounts:session"),
    setup: (input) => ipcRenderer.invoke("user-accounts:setup", input),
    login: (username, password) =>
      ipcRenderer.invoke("user-accounts:login", username, password),
    logout: () => ipcRenderer.invoke("user-accounts:logout"),
    list: () => ipcRenderer.invoke("user-accounts:list"),
    create: (input) => ipcRenderer.invoke("user-accounts:create", input),
    update: (id, patch) =>
      ipcRenderer.invoke("user-accounts:update", id, patch),
    resetPassword: (id, password) =>
      ipcRenderer.invoke("user-accounts:reset-password", id, password),
    changePassword: (current, next) =>
      ipcRenderer.invoke("user-accounts:change-password", current, next),
    onChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: import("@anypal/contracts").AccountSession,
      ) => listener(state);
      ipcRenderer.on("user-accounts:changed", handler);
      return () => ipcRenderer.removeListener("user-accounts:changed", handler);
    },
  },
  updates: {
    snapshot: () => ipcRenderer.invoke("app-updates:snapshot"),
    check: () => ipcRenderer.invoke("app-updates:check"),
    download: () => ipcRenderer.invoke("app-updates:download"),
    cancel: () => ipcRenderer.invoke("app-updates:cancel"),
    install: () => ipcRenderer.invoke("app-updates:install"),
    onChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: Parameters<typeof listener>[0],
      ) => listener(state);
      ipcRenderer.on("app-updates:changed", handler);
      return () => ipcRenderer.removeListener("app-updates:changed", handler);
    },
  },
  desktopShell: {
    setUnreadCount: (count) =>
      ipcRenderer.invoke("desktop-shell:unread-count", count),
    closeState: () => ipcRenderer.invoke("desktop-shell:close-state"),
    closeChoice: (choice, remember) =>
      ipcRenderer.invoke("desktop-shell:close-choice", choice, remember),
    onCloseRequest: (listener) => {
      ipcRenderer.on("desktop-shell:close-request", listener);
      return () =>
        ipcRenderer.removeListener("desktop-shell:close-request", listener);
    },
  },
  panelMenu: {
    action: (id, action) => ipcRenderer.invoke("panel-menu:action", id, action),
    update: (id, owner, request) =>
      ipcRenderer.invoke("panel-menu:update", id, owner, request),
    onAction: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: Parameters<typeof listener>[0],
      ) => listener(value);
      ipcRenderer.on("panel-menu:action", handler);
      return () => ipcRenderer.removeListener("panel-menu:action", handler);
    },
    prepare: () => ipcRenderer.invoke("panel-menu:prepare"),
    state: () => ipcRenderer.invoke("panel-menu:state"),
    onChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: Parameters<typeof listener>[0],
      ) => listener(state);
      ipcRenderer.on("panel-menu:changed", handler);
      return () => ipcRenderer.removeListener("panel-menu:changed", handler);
    },
    fit: (id, height) => ipcRenderer.invoke("panel-menu:fit", id, height),
    choose: (id, action) => ipcRenderer.invoke("panel-menu:choose", id, action),
    show: (request, owner) =>
      ipcRenderer.invoke("panel-menu:show", request, owner),
    dismiss: (owner) => ipcRenderer.invoke("panel-menu:dismiss", owner),
  },
  notifications: {
    action: (id, actionId, values) =>
      ipcRenderer.invoke("notifications:action", id, actionId, values),
    snapshot: () => ipcRenderer.invoke("notifications:snapshot"),
    change: (id, operation) =>
      ipcRenderer.invoke("notifications:change", id, operation),
    readAll: () => ipcRenderer.invoke("notifications:read-all"),
    clearRead: () => ipcRenderer.invoke("notifications:clear-read"),
    preferences: (value) =>
      ipcRenderer.invoke("notifications:preferences", value),
    context: (value) => ipcRenderer.invoke("notifications:context", value),
    center: (open, anchor) =>
      ipcRenderer.invoke("notifications:center", open, anchor),
    preview: (open, anchor) =>
      ipcRenderer.invoke("notifications:preview", open, anchor),
    settings: () => ipcRenderer.invoke("notifications:settings"),
    fitBanner: (height) =>
      ipcRenderer.invoke("notifications:fit-banner", height),
    dismiss: (id) => ipcRenderer.invoke("notifications:dismiss", id),
    overlay: () => ipcRenderer.invoke("notifications:overlay"),
    onChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@anypal/contracts").NotificationSnapshot,
      ) => listener(value);
      ipcRenderer.on("notifications:changed", handler);
      return () => {
        ipcRenderer.removeListener("notifications:changed", handler);
      };
    },
    onOverlay: (listener) => {
      ipcRenderer.on("notifications:overlay-changed", listener);
      return () => {
        ipcRenderer.removeListener("notifications:overlay-changed", listener);
      };
    },
    onNavigate: (listener) => {
      shellNavigationListener = listener;
      if (pendingShellNavigation) {
        listener(pendingShellNavigation);
        pendingShellNavigation = undefined;
      }
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: {
          projectId?: string;
          target: import("@anypal/contracts").NotificationTarget;
        },
      ) => listener(value);
      ipcRenderer.on("notifications:navigate", handler);
      return () => {
        ipcRenderer.removeListener("notifications:navigate", handler);
        if (shellNavigationListener === listener)
          shellNavigationListener = undefined;
      };
    },
  },
  composer: {
    browserAnnotationAction: (value) =>
      ipcRenderer.invoke("composer:browser-annotation-action", value),
    onBrowserAnnotation: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@anypal/contracts").BrowserAnnotationDraft,
      ) => listener(value);
      ipcRenderer.on("composer:browser-annotation", handler);
      return () =>
        ipcRenderer.removeListener("composer:browser-annotation", handler);
    },
    completeBrowserAnnotation: (requestId, accepted) =>
      ipcRenderer.invoke(
        "composer:browser-annotation-result",
        requestId,
        accepted,
      ),
    onFileAttachment: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: {
          projectId: string;
          sessionId?: string;
          sourcePath: string;
          attachment: import("@anypal/contracts").Attachment;
        },
      ) => listener(value);
      ipcRenderer.on("composer:add-file-attachment", handler);
      return () =>
        ipcRenderer.removeListener("composer:add-file-attachment", handler);
    },
    list: (projectId) => ipcRenderer.invoke("composer:list", projectId),
    call: (input) => ipcRenderer.invoke("composer:call", input),
    cancel: (requestId) => ipcRenderer.invoke("composer:cancel", requestId),
  },
  attachments: {
    localImage: (projectId, sessionId, path) =>
      ipcRenderer.invoke("attachments:local-image", {
        projectId,
        sessionId,
        path,
      }),
    extract: (id) => ipcRenderer.invoke("attachments:extract", id),
    resolve: (ids) => ipcRenderer.invoke("attachments:resolve", ids),
    thumbnail: (id) => ipcRenderer.invoke("attachments:thumbnail", id),
    preview: (id) => ipcRenderer.invoke("attachments:preview", id),
    pick: () => ipcRenderer.invoke("attachments:pick"),
    upload: (files) => ipcRenderer.invoke("attachments:upload", files),
  },
  surfaces: {
    composerWorkbenchCall: (id, call) =>
      ipcRenderer.invoke("surfaces:composer-workbench-call", id, call),
    commitComposerDraft: (binding, started) =>
      ipcRenderer.invoke("surfaces:commit-composer-draft", binding, started),
    composerDraftReceipt: (binding) =>
      ipcRenderer.invoke("surfaces:composer-draft-receipt", binding),
    onFrontendChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, id: string) =>
        listener(id);
      ipcRenderer.on("surfaces:frontend-changed", handler);
      return () =>
        ipcRenderer.removeListener("surfaces:frontend-changed", handler);
    },
    onConversationRequest: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        request: import("@anypal/contracts").NativeConversationRequest,
      ) => listener(request);
      ipcRenderer.on("surfaces:conversation-request", handler);
      return () =>
        ipcRenderer.removeListener("surfaces:conversation-request", handler);
    },
    claimConversationRequest: (id) =>
      ipcRenderer.invoke("surfaces:claim-conversation-request", id),
    completeConversationRequest: (id, error, started) =>
      ipcRenderer.invoke(
        "surfaces:complete-conversation-request",
        id,
        error,
        started,
      ),
    importMaterials: (request) =>
      ipcRenderer.invoke("surfaces:import-materials", request),
    stageDocument: (request) =>
      ipcRenderer.invoke("surfaces:stage-document", request),
    document: (html) => ipcRenderer.invoke("surfaces:document", html),
    releaseDocument: (url) =>
      ipcRenderer.invoke("surfaces:release-document", url),
    onClosePanel: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: { id: string; sessionId: string; resource?: string },
      ) => listener(value);
      ipcRenderer.on("surfaces:close-panel", handler);
      return () => {
        ipcRenderer.removeListener("surfaces:close-panel", handler);
      };
    },
    onOpenConversation: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: { projectId: string; sessionId: string },
      ) => listener(value);
      ipcRenderer.on("surfaces:open-conversation", handler);
      return () =>
        ipcRenderer.removeListener("surfaces:open-conversation", handler);
    },
    onOpenSettings: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: { id: string; page: string },
      ) => listener(value);
      ipcRenderer.on("surfaces:open-settings", handler);
      return () => {
        ipcRenderer.removeListener("surfaces:open-settings", handler);
      };
    },
    onPageScope: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: { requestId: string; projectId: string },
      ) => listener(value);
      ipcRenderer.on("surfaces:page-scope", handler);
      return () => {
        ipcRenderer.removeListener("surfaces:page-scope", handler);
      };
    },
    resolvePageScope: (requestId, sessionId) =>
      ipcRenderer.invoke("surfaces:page-scope-reply", { requestId, sessionId }),
    onOpenPanel: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: { id: string; sessionId: string; title: string },
      ) => listener(value);
      ipcRenderer.on("surfaces:open-panel", handler);
      return () => {
        ipcRenderer.removeListener("surfaces:open-panel", handler);
      };
    },
    onClosed: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, id: string) =>
        listener(id);
      ipcRenderer.on("surfaces:closed", handler);
      return () => {
        ipcRenderer.removeListener("surfaces:closed", handler);
      };
    },
    mount: (request) => ipcRenderer.invoke("surfaces:mount", request),
    switchPanel: (id, request) =>
      ipcRenderer.invoke("surfaces:switch-panel", id, request),
    suspendPanel: (id) => ipcRenderer.invoke("surfaces:suspend-panel", id),
    layout: (id, bounds) => ipcRenderer.invoke("surfaces:layout", id, bounds),
    updateStage: (id, state) =>
      ipcRenderer.invoke("surfaces:update-stage", id, state),
    updateConversation: (id, state) =>
      ipcRenderer.invoke("surfaces:update-conversation", id, state),
    rebindConversation: (id, sessionId) =>
      ipcRenderer.invoke("surfaces:rebind-conversation", id, sessionId),
    onFocusConversationMessage: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: { projectId: string; sessionId: string; messageId: string },
      ) => listener(value);
      ipcRenderer.on("surfaces:focus-conversation-message", handler);
      return () =>
        ipcRenderer.removeListener(
          "surfaces:focus-conversation-message",
          handler,
        );
    },
    onFocusComposerDraft: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        binding: import("@anypal/contracts").NativeComposerDraftBinding,
      ) => listener(binding);
      ipcRenderer.on("surfaces:focus-composer-draft", handler);
      return () =>
        ipcRenderer.removeListener("surfaces:focus-composer-draft", handler);
    },
    resizeGuide: (bounds) => ipcRenderer.send("surfaces:resize-guide", bounds),
    close: (id) => ipcRenderer.invoke("surfaces:close", id),
  },
  plugins: {
    fileAccess: {
      list: (owner, projectId) =>
        ipcRenderer.invoke("plugins:file-access:list", { owner, projectId }),
      choose: (owner, projectId, write) =>
        ipcRenderer.invoke("plugins:file-access:choose", {
          owner,
          projectId,
          write,
        }),
      remove: (owner, id) =>
        ipcRenderer.invoke("plugins:file-access:remove", { owner, id }),
    },
    market: {
      installationProgress: () =>
        ipcRenderer.invoke("plugins:market:installation-progress"),
      packagePreparation: () =>
        ipcRenderer.invoke("plugins:market:package-preparation"),
      cancelPackagePreparation: () =>
        ipcRenderer.invoke("plugins:market:cancel-package-preparation"),
      addPackage: (selector) =>
        ipcRenderer.invoke("plugins:market:add-package", selector),
      cancelPending: () => ipcRenderer.invoke("plugins:market:cancel-pending"),
      applyPendingNow: () =>
        ipcRenderer.invoke("plugins:market:apply-pending-now"),
      checkUpdates: () => ipcRenderer.invoke("plugins:market:check-updates"),
      snapshot: (refresh) =>
        ipcRenderer.invoke("plugins:market:snapshot", refresh),
      configure: (source) =>
        ipcRenderer.invoke("plugins:market:configure", source),
      planInstall: (id, digest) =>
        ipcRenderer.invoke("plugins:market:plan-install", { id, digest }),
      confirmInstall: (token) =>
        ipcRenderer.invoke("plugins:market:confirm-install", token),
      importPackage: () => ipcRenderer.invoke("plugins:market:import"),
      discardInstallPlan: (token) =>
        ipcRenderer.invoke("plugins:market:discard-plan", token),
      rollback: (id, digest) =>
        ipcRenderer.invoke("plugins:market:rollback", { id, digest }),
      versions: (id) => ipcRenderer.invoke("plugins:market:versions", id),
    },
    revisions: {
      prepare: (input) =>
        ipcRenderer.invoke("plugins:revisions:prepare", input),
      list: (pluginId) =>
        ipcRenderer.invoke("plugins:revisions:list", pluginId),
      install: (revisionId) =>
        ipcRenderer.invoke("plugins:revisions:install", revisionId),
      replace: (revisionId) =>
        ipcRenderer.invoke("plugins:revisions:replace", revisionId),
      preview: (revisionId) =>
        ipcRenderer.invoke("plugins:revisions:preview", revisionId),
      previews: (revisionId) =>
        ipcRenderer.invoke("plugins:revisions:previews", revisionId),
    },
    backgroundTasks: () => ipcRenderer.invoke("plugins:background-tasks"),
    backgroundFailures: () => ipcRenderer.invoke("plugins:background-failures"),
    dismissBackgroundFailure: (id) =>
      ipcRenderer.invoke("plugins:dismiss-background-failure", id),
    settings: (projectId, sessionId) =>
      ipcRenderer.invoke(
        "plugins:settings",
        sessionId ? { projectId, sessionId } : projectId,
      ),
    config: (id, projectId, sessionId) =>
      ipcRenderer.invoke("plugins:config", {
        id,
        projectId,
        ...(sessionId ? { sessionId } : {}),
      }),
    saveConfig: (input) => ipcRenderer.invoke("plugins:save-config", input),
    uiList: (projectId, sessionId) =>
      ipcRenderer.invoke(
        "plugins:ui-list",
        sessionId ? { projectId, sessionId } : projectId,
      ),
    hostCommandExecute: (input) =>
      ipcRenderer.invoke("plugins:host-command", input),
    defaultProviders: (projectId, sessionId) =>
      ipcRenderer.invoke("plugins:default-providers", { projectId, sessionId }),
    providerApprovals: (projectId, sessionId) =>
      ipcRenderer.invoke("plugins:provider-approvals", {
        projectId,
        sessionId,
      }),
    revokeProviderApproval: (input) =>
      ipcRenderer.invoke("plugins:provider-approval-revoke", input),
    setDefaultProvider: (input) =>
      ipcRenderer.invoke("plugins:default-provider-set", input),
    commandList: (projectId, sessionId) =>
      ipcRenderer.invoke(
        "plugins:command-list",
        sessionId ? { projectId, sessionId } : projectId,
      ),
    commandExecute: (input) =>
      ipcRenderer.invoke("plugins:command-execute", input),
    workbenches: (projectId, sessionId) =>
      ipcRenderer.invoke(
        "plugins:workbenches",
        sessionId ? { projectId, sessionId } : projectId,
      ),
    toolSlotOpen: (input) =>
      ipcRenderer.invoke("plugins:tool-slot-open", input),
    toolSlotCall: (token, input) =>
      ipcRenderer
        .invoke("plugins:tool-slot-call", token, input)
        .then(unwrapToolSlotReply),
    hostPanelOpen: (request) =>
      ipcRenderer.invoke("plugins:host-panel-open", request),
    hostPanelCall: (token, operation, input) =>
      ipcRenderer
        .invoke("plugins:host-panel-call", {
          token,
          operation,
          input,
        })
        .then(unwrapHostPanelReply),
    onHostPanelWeb: (listener) => {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: Parameters<typeof listener>[0],
      ) => listener(value);
      ipcRenderer.on("plugins:host-panel-web", receive);
      return () => {
        ipcRenderer.removeListener("plugins:host-panel-web", receive);
      };
    },
    onHostPanelTerminal: (listener) => {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: Parameters<typeof listener>[0],
      ) => listener(value);
      ipcRenderer.on("plugins:host-panel-terminal", receive);
      return () =>
        ipcRenderer.removeListener("plugins:host-panel-terminal", receive);
    },
    hostRenderer: (input) => ipcRenderer.invoke("plugins:host-renderer", input),
    uiCommand: (request, id, input) =>
      ipcRenderer.invoke("pal.ui.command.execute", { request, id, input }),
    uiRequest: (request) => ipcRenderer.invoke("plugins:ui-request", request),
    uiUnmount: (request) => ipcRenderer.invoke("plugins:ui-unmount", request),
    roleTaskCatalog: (request) =>
      ipcRenderer.invoke("plugins:role-task-catalog", request),
    startRoleTask: (request, input, draftBinding) =>
      ipcRenderer.invoke("plugins:role-task-start", {
        request,
        input,
        ...(draftBinding ? { draftBinding } : {}),
      }),
    onUiChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@anypal/contracts").PluginUiChange,
      ) => listener(value);
      ipcRenderer.on("plugins:ui-changed", handler);
      return () => {
        ipcRenderer.removeListener("plugins:ui-changed", handler);
      };
    },
    importSkill: (defaultPath, scope) =>
      ipcRenderer.invoke(
        "plugins:import-skill",
        scope
          ? { ...(defaultPath ? { defaultPath } : {}), scope }
          : defaultPath,
      ),
    list: (projectId, sessionId, options) =>
      ipcRenderer.invoke(
        "plugins:list",
        sessionId || options?.refresh
          ? {
              projectId,
              ...(sessionId ? { sessionId } : {}),
              ...(options?.refresh ? { refresh: true } : {}),
            }
          : projectId,
      ),
    themeBackground: (id, projectId) =>
      ipcRenderer.invoke("plugins:theme-background", { id, projectId }),
    hostInjection: (id, projectId) =>
      ipcRenderer.invoke("plugins:host-injection", { id, projectId }),
    importDirectory: () => ipcRenderer.invoke("plugins:import"),
    prepareEnable: (id, projectId, enabled, sessionId) =>
      ipcRenderer.invoke("plugins:prepare-enable", {
        id,
        projectId,
        enabled,
        ...(sessionId ? { sessionId } : {}),
      }),
    setEnabled: (id, projectId, enabled, token, sessionId) =>
      ipcRenderer.invoke("plugins:set-enabled", {
        id,
        projectId,
        enabled,
        ...(token ? { token } : {}),
        ...(sessionId ? { sessionId } : {}),
      }),
    remove: (id) => ipcRenderer.invoke("plugins:remove", id),
    reimportChangedId: (id) =>
      ipcRenderer.invoke("plugins:reimport-changed-id", id),
    translations: (projectId) =>
      ipcRenderer.invoke("plugins:translations", projectId),
  },
  ssh: {
    list: () => ipcRenderer.invoke("ssh:list"),
    save: (input, id) => ipcRenderer.invoke("ssh:save", { input, id }),
    connect: (id, secret) => ipcRenderer.invoke("ssh:connect", { id, secret }),
    disconnect: (id) => ipcRenderer.invoke("ssh:disconnect", id),
    remove: (id) => ipcRenderer.invoke("ssh:remove", id),
    importConfig: (alias) => ipcRenderer.invoke("ssh:import-config", alias),
    browse: (id, path) => ipcRenderer.invoke("ssh:browse", { id, path }),
    addProject: (id, path) =>
      ipcRenderer.invoke("ssh:add-project", { id, path }),
  },
  projects: {
    onChanged(listener) {
      const handler = () => listener();
      ipcRenderer.on("workspace:projects-changed", handler);
      return () =>
        ipcRenderer.removeListener("workspace:projects-changed", handler);
    },
    openers: (projectId) =>
      ipcRenderer.invoke("projects:openers", { projectId }),
    openWith: (id, opener) =>
      ipcRenderer.invoke("projects:open-with", { id, opener }),
    reveal: (id) => ipcRenderer.invoke("projects:reveal", id),
    relocate: (id) => ipcRenderer.invoke("projects:relocate", id),
    list: () => ipcRenderer.invoke("projects:list"),
    importDirectory: () => ipcRenderer.invoke("projects:import"),
    createDirectory: (name) => ipcRenderer.invoke("projects:create", name),
    select: (id) => ipcRenderer.invoke("projects:select", id),
    rename: (id, name) => ipcRenderer.invoke("projects:rename", { id, name }),
    remove: (id) => ipcRenderer.invoke("projects:remove", id),
  },
  tools: {
    settings: (scope) => ipcRenderer.invoke("tools:settings", scope),
    setEnabled: (ids, enabled, owner, scope) =>
      ipcRenderer.invoke("tools:set-enabled", {
        ids,
        enabled,
        owner,
        ...(scope ? { scope } : {}),
      }),
  },
  mcp: {
    login: (id, scope) => ipcRenderer.invoke("mcp:login", { id, scope }),
    cancelLogin: (id) => ipcRenderer.invoke("mcp:cancel-login", id),
    logout: (id) => ipcRenderer.invoke("mcp:logout", id),
    importConfigs: (source) => ipcRenderer.invoke("mcp:import", source),
    list: (scope) => ipcRenderer.invoke("mcp:list", scope),
    save: (input) => ipcRenderer.invoke("mcp:save", input),
    connect: (id, scope) =>
      ipcRenderer.invoke("mcp:connect", scope ? { id, scope } : id),
    disconnect: (id, scope) =>
      ipcRenderer.invoke("mcp:disconnect", scope ? { id, scope } : id),
    setEnabled: (id, enabled, scope) =>
      ipcRenderer.invoke("mcp:set-enabled", {
        id,
        enabled,
        ...(scope ? { scope } : {}),
      }),
    remove: (id) => ipcRenderer.invoke("mcp:remove", id),
  },
  approvals: {
    mode: () => ipcRenderer.invoke("approvals:mode"),
    setMode: (mode) => ipcRenderer.invoke("approvals:set-mode", mode),
    list: () => ipcRenderer.invoke("approvals:list"),
    resolve: (id, allow, remember = false) =>
      ipcRenderer.invoke("approvals:resolve", { id, allow, remember }),
    remembered: () => ipcRenderer.invoke("approvals:remembered"),
    revoke: (id) => ipcRenderer.invoke("approvals:revoke", id),
  },
  app: {
    linkPreview: (url) => ipcRenderer.invoke("app:link-preview", url),
    setZoom: (factor) => ipcRenderer.invoke("app:set-zoom", factor),
    getVersion: () => ipcRenderer.invoke("app:get-version") as Promise<string>,
    setTheme: (theme) => ipcRenderer.invoke("app:set-theme", theme),
    onPluginThemeRequest: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        mode: "system" | "light" | "dark",
      ) => listener(mode);
      ipcRenderer.on("app:plugin-theme-request", handler);
      return () =>
        ipcRenderer.removeListener("app:plugin-theme-request", handler);
    },
  },
  conversations: {
    onChanged(listener) {
      const handler = (
        _event: Electron.IpcRendererEvent,
        change: { sessionId: string; projectId: string; deleted: boolean },
      ) => listener(change);
      ipcRenderer.on("workspace:conversations-changed", handler);
      return () =>
        ipcRenderer.removeListener("workspace:conversations-changed", handler);
    },
    workspace: (projectId, sessionId) =>
      ipcRenderer.invoke("conversations:workspace", {
        projectId,
        ...(sessionId ? { sessionId } : {}),
      }),
    setBookmark: (id, projectId, messageId, bookmarked) =>
      ipcRenderer.invoke("conversations:set-bookmark", {
        id,
        projectId,
        messageId,
        bookmarked,
      }),
    previewMessageDeletion: (id, projectId, messageId) =>
      ipcRenderer.invoke("conversations:preview-message-deletion", {
        id,
        projectId,
        messageId,
      }),
    deleteMessageTurn: (id, projectId, messageId, revision) =>
      ipcRenderer.invoke("conversations:delete-message-turn", {
        id,
        projectId,
        messageId,
        revision,
      }),
    fork: (id, projectId, messageId, editContent) =>
      ipcRenderer.invoke("conversations:fork", {
        id,
        projectId,
        messageId,
        ...(editContent !== undefined ? { editContent } : {}),
      }),
    clearQueuedInputs: (id, projectId, expectedIds, expectedContents) =>
      ipcRenderer.invoke("conversations:clear-queue", {
        id,
        projectId,
        expectedIds,
        ...(expectedContents ? { expectedContents } : {}),
      }),
    changeQueuedInput: (id, projectId, messageId, change) =>
      ipcRenderer.invoke("conversations:change-queued-input", {
        id,
        projectId,
        messageId,
        change,
      }),
    update: (id, patch) =>
      ipcRenderer.invoke("conversations:update", { id, patch }),
    delete: (id, forgetDerivedData = false) =>
      ipcRenderer.invoke("conversations:delete", { id, forgetDerivedData }),
    list: (id) => ipcRenderer.invoke("conversations:list", id),
    search: (projectIds, query) =>
      ipcRenderer.invoke("conversations:search", { projectIds, query }),
    create: (id, options) =>
      ipcRenderer.invoke("conversations:create", id, options),
    get: (id: SessionId) => ipcRenderer.invoke("conversations:get", id),
  },
  connections: {
    discover: () => ipcRenderer.invoke("connections:discover"),
    modelOptions: (id, model) =>
      ipcRenderer.invoke("connections:model-options", id, model),
    adapters: () => ipcRenderer.invoke("connections:adapters"),
    list: () => ipcRenderer.invoke("connections:list"),
    save: (input) => ipcRenderer.invoke("connections:save", input),
    inspect: (id) => ipcRenderer.invoke("connections:inspect", id),
    login: (id) => ipcRenderer.invoke("connections:login", id),
    logout: (id) => ipcRenderer.invoke("connections:logout", id),
    cancelLogin: (id) => ipcRenderer.invoke("connections:cancel-login", id),
    remove: (id) => ipcRenderer.invoke("connections:remove", id),
  },
  vendorAccounts: {
    list: () => ipcRenderer.invoke("vendor-accounts:list"),
    start: (vendorId) => ipcRenderer.invoke("vendor-accounts:start", vendorId),
    respond: (loginId, promptId, value) =>
      ipcRenderer.invoke("vendor-accounts:respond", {
        loginId,
        promptId,
        value,
      }),
    cancel: (loginId) => ipcRenderer.invoke("vendor-accounts:cancel", loginId),
    remove: (accountId) =>
      ipcRenderer.invoke("vendor-accounts:remove", accountId),
    refresh: (accountId) =>
      ipcRenderer.invoke("vendor-accounts:refresh", accountId),
    setModels: (accountId, modelIds) =>
      ipcRenderer.invoke("vendor-accounts:set-models", { accountId, modelIds }),
    setEnabled: (accountId, enabled) =>
      ipcRenderer.invoke("vendor-accounts:set-enabled", { accountId, enabled }),
    onEvent: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: VendorLoginEvent,
      ) => listener(value);
      ipcRenderer.on("vendor-accounts:event", handler);
      return () => ipcRenderer.removeListener("vendor-accounts:event", handler);
    },
  },
  models: {
    localEmbeddings: () => ipcRenderer.invoke("models:local-embeddings"),
    installLocalEmbedding: (model: string) =>
      ipcRenderer.invoke("models:install-local-embedding", model),
    setLocalEmbeddingEnabled: (model: string, enabled: boolean) =>
      ipcRenderer.invoke("models:set-local-embedding-enabled", {
        model,
        enabled,
      }),
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke("models:set-enabled", { id, enabled }),
    deleteProfile: (id: string) => ipcRenderer.invoke("models:delete", id),
    duplicateProfile: (id: string, name: string) =>
      ipcRenderer.invoke("models:duplicate", { id, name }),
    catalog: () => ipcRenderer.invoke("models:catalog"),
    refreshCatalog: () => ipcRenderer.invoke("models:refresh-catalog"),
    test: (input) => ipcRenderer.invoke("models:test", input),
    listProfiles: () => ipcRenderer.invoke("models:list-profiles"),
    saveProfile: (input: SaveModelProfileInput) =>
      ipcRenderer.invoke("models:save-profile", input),
    discoverModels: (input: DiscoverModelsInput) =>
      ipcRenderer.invoke("models:discover", input),
  },
  runs: {
    timing: (input) => ipcRenderer.invoke("runs:timing", input),
    interruptWithQueued: (input) =>
      ipcRenderer.invoke("runs:interrupt-with-queued", input),
    retryQueued: (input) => ipcRenderer.invoke("runs:retry-queued", input),
    steerQueued: (input) => ipcRenderer.invoke("runs:steer-queued", input),
    list: () => ipcRenderer.invoke("runs:list"),
    enqueue: (input) => ipcRenderer.invoke("runs:enqueue", input),
    start: (input: StartRunInput, draftBinding) =>
      ipcRenderer.invoke(
        "runs:start",
        draftBinding ? { input, draftBinding } : input,
      ),
    cancel: (runId: RunId) => ipcRenderer.invoke("runs:cancel", runId),
    continueWithoutWorkspace: (runId: RunId) =>
      ipcRenderer.invoke("runs:continue-without-workspace", runId),
    onEvent: (listener: (event: RunEvent) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: RunEvent,
      ): void => listener(value);
      ipcRenderer.on("runs:event", handler);
      return () => ipcRenderer.removeListener("runs:event", handler);
    },
  },
  network: {
    snapshot: () => ipcRenderer.invoke("network:snapshot"),
    save: (settings) => ipcRenderer.invoke("network:save", settings),
    test: (settings) => ipcRenderer.invoke("network:test", settings),
  },
};

contextBridge.exposeInMainWorld("pal", api);
window.addEventListener(
  "pointerdown",
  () => ipcRenderer.send("notifications:outside"),
  true,
);

let shellReady = false;
let pendingNewChat = false;
ipcRenderer.on("user-accounts:changed", (_event, state) => {
  if (!state.user) shellReady = false;
});
window.addEventListener("pal.shell-ready", () => {
  shellReady = true;
  if (pendingNewChat) {
    pendingNewChat = false;
    window.dispatchEvent(new Event("pal.new-conversation"));
  }
});
ipcRenderer.on("desktop-shell:new-chat", () => {
  if (shellReady) window.dispatchEvent(new Event("pal.new-conversation"));
  else pendingNewChat = true;
});
