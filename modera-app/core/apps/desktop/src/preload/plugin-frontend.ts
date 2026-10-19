import { publicDialogStyles } from "@modera/ui/public-dialog-styles";
import { createPublicCapabilities } from "@modera/plugin-sdk/public-capabilities";
import { mountPublicInteractions } from "@modera/plugin-sdk/public-interaction-view";
import { createSlotsApi } from "@modera/plugin-sdk/slots";
import { contextBridge, ipcRenderer } from "electron";
import type { PluginFrontendApi } from "@modera/contracts";
// Deliberately not the application preload: no raw IPC, files, credentials or approval API.
let bindingEpoch = 0;
const workspaceListeners = new Set<
  (binding: { active: boolean; projectId: string; sessionId: string }) => void
>();
ipcRenderer.on("frontend:workspace-changed", (_event, binding) => {
  bindingEpoch = binding.epoch;
  for (const listener of workspaceListeners) listener(binding);
});
const api: PluginFrontendApi = {
  ...createPublicCapabilities(
    (operation, input) =>
      ipcRenderer.invoke("frontend:public", {
        operation,
        input,
        epoch: bindingEpoch,
      }),
    (listener) => {
      const handler = () => listener();
      ipcRenderer.on("frontend:changed", handler);
      workspaceListeners.add(handler);
      return () => {
        ipcRenderer.removeListener("frontend:changed", handler);
        workspaceListeners.delete(handler);
      };
    },
  ),
  slots: createSlotsApi(
    (request) =>
      ipcRenderer.invoke("frontend:slots", { request, epoch: bindingEpoch }),
    (listener) => {
      const changed = () => listener();
      ipcRenderer.on("frontend:changed", changed);
      workspaceListeners.add(changed);
      return () => {
        ipcRenderer.removeListener("frontend:changed", changed);
        workspaceListeners.delete(changed);
      };
    },
  ),
  providers: {
    isAvailable: (id, version = 1) =>
      ipcRenderer.invoke("frontend:providers", {
        operation: "available",
        id,
        version,
        epoch: bindingEpoch,
      }),
    execute: (id, input, version = 1) =>
      ipcRenderer.invoke("frontend:providers", {
        operation: "execute",
        id,
        version,
        input,
        epoch: bindingEpoch,
      }),
    onChanged(listener) {
      const handler = () => listener();
      ipcRenderer.on("frontend:changed", handler);
      workspaceListeners.add(handler);
      return () => {
        ipcRenderer.removeListener("frontend:changed", handler);
        workspaceListeners.delete(handler);
      };
    },
  },
  commands: {
    onChanged(listener) {
      const handler = () => listener();
      ipcRenderer.on("frontend:changed", handler);
      workspaceListeners.add(handler);
      return () => {
        ipcRenderer.removeListener("frontend:changed", handler);
        workspaceListeners.delete(handler);
      };
    },
    isAvailable: (id) =>
      ipcRenderer.invoke("frontend:command-available", {
        id,
        epoch: bindingEpoch,
      }),
    execute: (id, input) =>
      ipcRenderer.invoke("frontend:command", {
        id,
        input,
        epoch: bindingEpoch,
      }),
  },
  context: {
    get: () => ipcRenderer.invoke("frontend:context", bindingEpoch),
    retain: (retained) =>
      ipcRenderer.invoke("frontend:context-retain", retained),
    subscribe(listener) {
      let alive = true,
        sequence = 0;
      const read = async () => {
        const selected = ++sequence;
        try {
          const value = await api.context.get();
          if (alive && sequence === selected) listener(value);
        } catch {
          /* Revoked bindings resume through the next host event. */
        }
      };
      const changed: Parameters<
        PluginFrontendApi["workspace"]["onChanged"]
      >[0] = (binding) => {
        if (binding.active) void read();
        else {
          ++sequence;
          if (alive)
            listener({
              active: false,
              revision: bindingEpoch,
              project: { id: binding.projectId },
              session: binding.sessionId ? { id: binding.sessionId } : null,
              workspace: null,
            });
        }
      };
      workspaceListeners.add(changed);
      void read();
      return () => {
        alive = false;
        ++sequence;
        workspaceListeners.delete(changed);
      };
    },
  },
  workspace: {
    onChanged: (listener) => {
      workspaceListeners.add(listener);
      return () => {
        workspaceListeners.delete(listener);
      };
    },
    current: () =>
      ipcRenderer.invoke("frontend:workspace-current", bindingEpoch),
    readDirectory: (path = "", offset = 0) =>
      ipcRenderer.invoke("frontend:workspace-directory", {
        path,
        offset,
        epoch: bindingEpoch,
      }),
  },
  listModels: () => ipcRenderer.invoke("frontend:list-models"),
  pickWorkspaceDirectory: () =>
    ipcRenderer.invoke("frontend:pick-workspace-directory"),
  requestConversation: (input) =>
    ipcRenderer.invoke("frontend:request-conversation", input),
  focusComposerDraft: (input) =>
    ipcRenderer.invoke("frontend:focus-composer-draft", input),
  layoutComposerDraft: async () => {
    throw new Error("Native composer slots require an opaque workbench frame");
  },
  materials: {
    upload: (files) => ipcRenderer.invoke("frontend:materials-upload", files),
    resolve: (ids) => ipcRenderer.invoke("frontend:materials-resolve", ids),
    extract: (id) => ipcRenderer.invoke("frontend:materials-extract", id),
  },
  notifications: {
    publish: (input) =>
      ipcRenderer.invoke("frontend:notification", "publish", input),
    update: (id, patch) =>
      ipcRenderer.invoke("frontend:notification", "update", { id, patch }),
  },
  openSettings: (page) => ipcRenderer.invoke("frontend:open-settings", page),
  openConversation: (sessionId) =>
    ipcRenderer.invoke("frontend:open-conversation", sessionId),
  focusConversationMessage: (messageId, sessionId, mode) =>
    ipcRenderer.invoke(
      "frontend:focus-conversation-message",
      messageId,
      sessionId,
      mode,
    ),
  extractConversationAttachment: (sessionId, messageId, attachmentId) =>
    ipcRenderer.invoke("frontend:extract-conversation-attachment", {
      sessionId,
      messageId,
      attachmentId,
    }),
  ready: () => ipcRenderer.invoke("frontend:ready"),
  settings: {
    commands: {
      execute: (id, input) =>
        ipcRenderer.invoke("frontend:settings", "action", {
          id,
          value: JSON.stringify(input),
        }),
    },
    read: (scope) => ipcRenderer.invoke("frontend:settings", "read", { scope }),
    save: (revision, overrides, scope) =>
      ipcRenderer.invoke("frontend:settings", "save", {
        revision,
        overrides,
        scope,
      }),
    action: (id, value) =>
      ipcRenderer.invoke("frontend:settings", "action", {
        id,
        ...(value === undefined ? {} : { value }),
      }),
    pickFile: () => ipcRenderer.invoke("frontend:settings", "pickFile"),
  },
  openPanel: (id, resource) =>
    ipcRenderer.invoke("frontend:open-panel", id, resource),
  openFile: (path) => ipcRenderer.invoke("frontend:open-file", path),
  copyText: (text) => ipcRenderer.invoke("frontend:copy-text", text),
  webPreview: {
    capture: () => ipcRenderer.invoke("frontend:web-capture"),
    command: (command) => ipcRenderer.invoke("frontend:web-command", command),
    layout: (bounds) => ipcRenderer.invoke("frontend:web-layout", bounds),
    onChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: import("@modera/contracts").WebPreviewState,
      ) => listener(state);
      ipcRenderer.on("frontend:web-changed", handler);
      return () => {
        ipcRenderer.removeListener("frontend:web-changed", handler);
      };
    },
  },
  terminal: {
    attach: () => ipcRenderer.invoke("frontend:terminal-attach"),
    create: (options) =>
      ipcRenderer.invoke("frontend:terminal-create", options),
    write: (id, data) =>
      ipcRenderer.invoke("frontend:terminal-write", { id, data }),
    resize: (id, cols, rows) =>
      ipcRenderer.invoke("frontend:terminal-resize", { id, cols, rows }),
    close: (id) => ipcRenderer.invoke("frontend:terminal-close", { id }),
    onOutput: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@modera/contracts").TerminalOutputEvent,
      ) => listener(value);
      ipcRenderer.on("frontend:terminal-output", handler);
      return () =>
        ipcRenderer.removeListener("frontend:terminal-output", handler);
    },
    onExit: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@modera/contracts").TerminalExitEvent,
      ) => listener(value);
      ipcRenderer.on("frontend:terminal-exit", handler);
      return () =>
        ipcRenderer.removeListener("frontend:terminal-exit", handler);
    },
  },
  onChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("frontend:changed", handler);
    return () => {
      ipcRenderer.removeListener("frontend:changed", handler);
    };
  },
  onThemeChanged: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      theme: import("@modera/contracts").PluginSurfaceTheme,
    ) => listener(theme);
    ipcRenderer.on("frontend:theme-changed", handler);
    return () => ipcRenderer.removeListener("frontend:theme-changed", handler);
  },
  setTheme: (mode) => ipcRenderer.invoke("frontend:set-theme", mode),
  snapshot: () => ipcRenderer.invoke("frontend:snapshot", bindingEpoch),
  action: (id, value) =>
    ipcRenderer.invoke("frontend:action", {
      id,
      epoch: bindingEpoch,
      ...(value === undefined ? {} : { value }),
    }),
};
contextBridge.exposeInMainWorld("moderaPlugin", api);
contextBridge.exposeInMainWorld("palPlugin", api);
ipcRenderer.on("frontend:ping", () => ipcRenderer.send("frontend:pong"));
window.addEventListener(
  "pointerdown",
  () => ipcRenderer.send("notifications:outside"),
  true,
);

window.addEventListener("DOMContentLoaded", () => {
  // The host mounts an inert local bootstrap before assigning the surface binding.
  if (location.pathname.startsWith("/__modera_guest__/")) return;
  const call = (operation: string, input: unknown) =>
    ipcRenderer.invoke("frontend:public", {
      operation,
      input,
      epoch: bindingEpoch,
    });
  mountPublicInteractions(
    {
      list: () => call("interaction.list", {}),
      respond: (id, value) => call("interaction.respond", { id, value }),
      action: (id, action) => call("interaction.action", { id, action }),
      onChanged(listener) {
        const off = api.onChanged(listener);
        const changed = () => listener();
        workspaceListeners.add(changed);
        return () => {
          off();
          workspaceListeners.delete(changed);
        };
      },
    },
    document.body,
    { dialogStyles: publicDialogStyles },
  );
});
