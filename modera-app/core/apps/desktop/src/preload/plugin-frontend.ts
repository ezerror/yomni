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
ipcRenderer.on("pal.frontend.workspace-changed", (_event, binding) => {
  bindingEpoch = binding.epoch;
  for (const listener of workspaceListeners) listener(binding);
});
const api: PluginFrontendApi = {
  ...createPublicCapabilities(
    (operation, input) =>
      ipcRenderer.invoke("pal.frontend.public", {
        operation,
        input,
        epoch: bindingEpoch,
      }),
    (listener) => {
      const handler = () => listener();
      ipcRenderer.on("pal.frontend.changed", handler);
      workspaceListeners.add(handler);
      return () => {
        ipcRenderer.removeListener("pal.frontend.changed", handler);
        workspaceListeners.delete(handler);
      };
    },
  ),
  slots: createSlotsApi(
    (request) =>
      ipcRenderer.invoke("pal.frontend.slots", {
        request,
        epoch: bindingEpoch,
      }),
    (listener) => {
      const changed = () => listener();
      ipcRenderer.on("pal.frontend.changed", changed);
      workspaceListeners.add(changed);
      return () => {
        ipcRenderer.removeListener("pal.frontend.changed", changed);
        workspaceListeners.delete(changed);
      };
    },
  ),
  providers: {
    isAvailable: (id, version = 1) =>
      ipcRenderer.invoke("pal.frontend.providers", {
        operation: "available",
        id,
        version,
        epoch: bindingEpoch,
      }),
    execute: (id, input, version = 1) =>
      ipcRenderer.invoke("pal.frontend.providers", {
        operation: "execute",
        id,
        version,
        input,
        epoch: bindingEpoch,
      }),
    onChanged(listener) {
      const handler = () => listener();
      ipcRenderer.on("pal.frontend.changed", handler);
      workspaceListeners.add(handler);
      return () => {
        ipcRenderer.removeListener("pal.frontend.changed", handler);
        workspaceListeners.delete(handler);
      };
    },
  },
  commands: {
    onChanged(listener) {
      const handler = () => listener();
      ipcRenderer.on("pal.frontend.changed", handler);
      workspaceListeners.add(handler);
      return () => {
        ipcRenderer.removeListener("pal.frontend.changed", handler);
        workspaceListeners.delete(handler);
      };
    },
    isAvailable: (id) =>
      ipcRenderer.invoke("pal.commands.isAvailable", {
        id,
        epoch: bindingEpoch,
      }),
    execute: (id, input) =>
      ipcRenderer.invoke("pal.commands.execute", {
        id,
        input,
        epoch: bindingEpoch,
      }),
  },
  context: {
    get: () => ipcRenderer.invoke("pal.frontend.context", bindingEpoch),
    retain: (retained) =>
      ipcRenderer.invoke("pal.frontend.context-retain", retained),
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
      ipcRenderer.invoke("pal.frontend.workspace-current", bindingEpoch),
    readDirectory: (path = "", offset = 0) =>
      ipcRenderer.invoke("pal.frontend.workspace-directory", {
        path,
        offset,
        epoch: bindingEpoch,
      }),
  },
  listModels: () => ipcRenderer.invoke("pal.frontend.list-models"),
  pickWorkspaceDirectory: () =>
    ipcRenderer.invoke("pal.frontend.pick-workspace-directory"),
  requestConversation: (input) =>
    ipcRenderer.invoke("pal.frontend.request-conversation", input),
  focusComposerDraft: (input) =>
    ipcRenderer.invoke("pal.frontend.focus-composer-draft", input),
  layoutComposerDraft: async () => {
    throw new Error("Native composer slots require an opaque workbench frame");
  },
  materials: {
    upload: (files) =>
      ipcRenderer.invoke("pal.frontend.materials-upload", files),
    resolve: (ids) => ipcRenderer.invoke("pal.frontend.materials-resolve", ids),
    extract: (id) => ipcRenderer.invoke("pal.frontend.materials-extract", id),
  },
  notifications: {
    publish: (input) =>
      ipcRenderer.invoke("pal.frontend.notification", "publish", input),
    update: (id, patch) =>
      ipcRenderer.invoke("pal.frontend.notification", "update", { id, patch }),
  },
  openSettings: (page) =>
    ipcRenderer.invoke("pal.frontend.open-settings", page),
  openConversation: (sessionId) =>
    ipcRenderer.invoke("pal.frontend.open-conversation", sessionId),
  focusConversationMessage: (messageId, sessionId, mode) =>
    ipcRenderer.invoke(
      "pal.frontend.focus-conversation-message",
      messageId,
      sessionId,
      mode,
    ),
  extractConversationAttachment: (sessionId, messageId, attachmentId) =>
    ipcRenderer.invoke("pal.frontend.extract-conversation-attachment", {
      sessionId,
      messageId,
      attachmentId,
    }),
  ready: () => ipcRenderer.invoke("pal.frontend.ready"),
  settings: {
    commands: {
      execute: (id, input) =>
        ipcRenderer.invoke("pal.settings.commands.execute", {
          id,
          input,
        }),
    },
    read: (scope) =>
      ipcRenderer.invoke("pal.frontend.settings", "read", { scope }),
    save: (revision, overrides, scope) =>
      ipcRenderer.invoke("pal.frontend.settings", "save", {
        revision,
        overrides,
        scope,
      }),
    action: (id, value) =>
      ipcRenderer.invoke("pal.frontend.settings", "action", {
        id,
        ...(value === undefined ? {} : { value }),
      }),
    pickFile: () => ipcRenderer.invoke("pal.frontend.settings", "pickFile"),
  },
  openPanel: (id, resource) =>
    ipcRenderer.invoke("pal.frontend.open-panel", id, resource),
  openFile: (path) => ipcRenderer.invoke("pal.frontend.open-file", path),
  copyText: (text) => ipcRenderer.invoke("pal.frontend.copy-text", text),
  webPreview: {
    capture: () => ipcRenderer.invoke("pal.frontend.web-capture"),
    command: (command) =>
      ipcRenderer.invoke("pal.frontend.web-command", command),
    layout: (bounds) => ipcRenderer.invoke("pal.frontend.web-layout", bounds),
    onChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: import("@modera/contracts").WebPreviewState,
      ) => listener(state);
      ipcRenderer.on("pal.frontend.web-changed", handler);
      return () => {
        ipcRenderer.removeListener("pal.frontend.web-changed", handler);
      };
    },
  },
  terminal: {
    attach: () => ipcRenderer.invoke("pal.frontend.terminal-attach"),
    create: (options) =>
      ipcRenderer.invoke("pal.frontend.terminal-create", options),
    write: (id, data) =>
      ipcRenderer.invoke("pal.frontend.terminal-write", { id, data }),
    resize: (id, cols, rows) =>
      ipcRenderer.invoke("pal.frontend.terminal-resize", { id, cols, rows }),
    close: (id) => ipcRenderer.invoke("pal.frontend.terminal-close", { id }),
    onOutput: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@modera/contracts").TerminalOutputEvent,
      ) => listener(value);
      ipcRenderer.on("pal.frontend.terminal-output", handler);
      return () =>
        ipcRenderer.removeListener("pal.frontend.terminal-output", handler);
    },
    onExit: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@modera/contracts").TerminalExitEvent,
      ) => listener(value);
      ipcRenderer.on("pal.frontend.terminal-exit", handler);
      return () =>
        ipcRenderer.removeListener("pal.frontend.terminal-exit", handler);
    },
  },
  onChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("pal.frontend.changed", handler);
    return () => {
      ipcRenderer.removeListener("pal.frontend.changed", handler);
    };
  },
  onThemeChanged: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      theme: import("@modera/contracts").PluginSurfaceTheme,
    ) => listener(theme);
    ipcRenderer.on("pal.frontend.theme-changed", handler);
    return () =>
      ipcRenderer.removeListener("pal.frontend.theme-changed", handler);
  },
  setTheme: (mode) => ipcRenderer.invoke("pal.frontend.set-theme", mode),
  snapshot: () => ipcRenderer.invoke("pal.frontend.snapshot", bindingEpoch),
  action: (id, value) =>
    ipcRenderer.invoke("pal.frontend.action", {
      id,
      epoch: bindingEpoch,
      ...(value === undefined ? {} : { value }),
    }),
};
contextBridge.exposeInMainWorld("palPlugin", api);
ipcRenderer.on("pal.frontend.ping", () =>
  ipcRenderer.send("pal.frontend.pong"),
);
window.addEventListener(
  "pointerdown",
  () => ipcRenderer.send("notifications:outside"),
  true,
);

window.addEventListener("DOMContentLoaded", () => {
  // The host mounts an inert local bootstrap before assigning the surface binding.
  if (location.pathname.startsWith("/__modera_guest__/")) return;
  const call = (operation: string, input: unknown) =>
    ipcRenderer.invoke("pal.frontend.public", {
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
