import { unwrapHostResult } from "@anypal/contracts";
import { encodeBridgeApi } from "./bridge-errors";
import "./native-pointer";
import { publicCommandId } from "@anypal/contracts";
import { isFrontendCommand } from "@anypal/contracts";
import {
  focusRingReset,
  publicDialogStyles,
} from "@anypal/ui/public-dialog-styles";
import { createPublicCapabilities } from "@anypal/plugin-sdk/public-capabilities";
import { mountPublicInteractions } from "@anypal/plugin-sdk/public-interaction-view";
import { createSlotsApi } from "@anypal/plugin-sdk/slots";
import { createFrontendServiceTransport } from "@anypal/plugin-sdk/frontend-services";
import { contextBridge, ipcRenderer } from "electron";
import type { PluginFrontendApi } from "@anypal/contracts";
// Deliberately not the application preload: no raw IPC, files, credentials or approval API.
let bindingEpoch = 0;
const invokeFrontend = (id: string, ...args: unknown[]) =>
  isFrontendCommand(id)
    ? ipcRenderer.invoke("pal.command.execute", {
        id,
        input: { args },
        epoch: bindingEpoch,
      })
    : ipcRenderer.invoke(id, ...args);
const workspaceListeners = new Set<
  (binding: { active: boolean; projectId: string; sessionId: string }) => void
>();
ipcRenderer.on("pal.frontend.workspace-changed", (_event, binding) => {
  bindingEpoch = binding.epoch;
  for (const listener of workspaceListeners) listener(binding);
});
const api: PluginFrontendApi = {
  services: createFrontendServiceTransport((operation, input) =>
    ipcRenderer
      .invoke(`pal.service.${operation}`, {
        ...(input as object),
        epoch: bindingEpoch,
      })
      .then(unwrapHostResult),
  ),
  ...createPublicCapabilities(
    (operation, input) =>
      ipcRenderer.invoke("pal.command.execute", {
        id: publicCommandId(operation),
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
      invokeFrontend("pal.frontend.slots", {
        request,
        epoch: bindingEpoch,
      }).then(unwrapHostResult),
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
      invokeFrontend("pal.frontend.providers", {
        operation: "available",
        id,
        version,
        epoch: bindingEpoch,
      }),
    execute: (id, input, version = 1) =>
      invokeFrontend("pal.frontend.providers", {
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
  command: {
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
      ipcRenderer.invoke("pal.command.isAvailable", {
        id,
        epoch: bindingEpoch,
      }),
    execute: (id, input) =>
      ipcRenderer.invoke("pal.command.execute", {
        id,
        input,
        epoch: bindingEpoch,
      }),
  },
  context: {
    get: () => invokeFrontend("pal.frontend.context", bindingEpoch),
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
      const changed = (binding: {
        active: boolean;
        projectId: string;
        sessionId: string;
      }) => {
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
  listModels: () => invokeFrontend("pal.frontend.list-models"),
  pickWorkspaceDirectory: () =>
    invokeFrontend("pal.frontend.pick-workspace-directory"),
  requestConversation: (input) =>
    invokeFrontend("pal.frontend.request-conversation", input),
  focusComposerDraft: (input) =>
    invokeFrontend("pal.frontend.focus-composer-draft", input),
  layoutComposerDraft: async () => {
    throw new Error("Native composer slots require an opaque workbench frame");
  },
  materials: {
    upload: (files) => invokeFrontend("pal.frontend.materials-upload", files),
    resolve: (ids) => invokeFrontend("pal.frontend.materials-resolve", ids),
    extract: (id) => invokeFrontend("pal.frontend.materials-extract", id),
  },
  openSettings: (page) => invokeFrontend("pal.frontend.open-settings", page),
  openConversation: (sessionId) =>
    invokeFrontend("pal.frontend.open-conversation", sessionId),
  focusConversationMessage: (messageId, sessionId, mode) =>
    ipcRenderer.invoke(
      "pal.frontend.focus-conversation-message",
      messageId,
      sessionId,
      mode,
    ),
  extractConversationAttachment: (sessionId, messageId, attachmentId) =>
    invokeFrontend("pal.frontend.extract-conversation-attachment", {
      sessionId,
      messageId,
      attachmentId,
    }),
  ready: () => invokeFrontend("pal.frontend.ready"),
  settings: {
    read: () => invokeFrontend("pal.frontend.settings", "read", {}),
    save: (revision, overrides) =>
      invokeFrontend("pal.frontend.settings", "save", {
        revision,
        overrides,
      }),
    pickFile: () => invokeFrontend("pal.frontend.settings", "pickFile"),
  },
  openPanel: (id, resource) =>
    invokeFrontend("pal.frontend.open-panel", id, resource),
  openFile: (path) => invokeFrontend("pal.frontend.open-file", path),
  copyText: (text) => invokeFrontend("pal.frontend.copy-text", text),
  webPreview: {
    capture: () => invokeFrontend("pal.frontend.web-capture"),
    command: (command) => invokeFrontend("pal.frontend.web-command", command),
    layout: (bounds) => invokeFrontend("pal.frontend.web-layout", bounds),
    onChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: import("@anypal/contracts").WebPreviewState,
      ) => listener(state);
      ipcRenderer.on("pal.frontend.web-changed", handler);
      return () => {
        ipcRenderer.removeListener("pal.frontend.web-changed", handler);
      };
    },
  },
  terminal: {
    attach: () => invokeFrontend("pal.frontend.terminal-attach"),
    write: (id, data) =>
      invokeFrontend("pal.frontend.terminal-write", { id, data }),
    resize: (id, cols, rows) =>
      invokeFrontend("pal.frontend.terminal-resize", { id, cols, rows }),
    close: (id) => invokeFrontend("pal.frontend.terminal-close", { id }),
    onOutput: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@anypal/contracts").TerminalOutputEvent,
      ) => listener(value);
      ipcRenderer.on("pal.frontend.terminal-output", handler);
      return () =>
        ipcRenderer.removeListener("pal.frontend.terminal-output", handler);
    },
    onExit: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@anypal/contracts").TerminalExitEvent,
      ) => listener(value);
      ipcRenderer.on("pal.frontend.terminal-exit", handler);
      return () =>
        ipcRenderer.removeListener("pal.frontend.terminal-exit", handler);
    },
  },
  onChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("pal.frontend.changed", handler);
    workspaceListeners.add(handler);
    return () => {
      ipcRenderer.removeListener("pal.frontend.changed", handler);
      workspaceListeners.delete(handler);
    };
  },
  onThemeChanged: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      theme: import("@anypal/contracts").PluginSurfaceTheme,
    ) => listener(theme);
    ipcRenderer.on("pal.frontend.theme-changed", handler);
    return () =>
      ipcRenderer.removeListener("pal.frontend.theme-changed", handler);
  },
  snapshot: () => invokeFrontend("pal.frontend.snapshot", bindingEpoch),
  action: (id, value) =>
    invokeFrontend("pal.frontend.action", {
      id,
      epoch: bindingEpoch,
      ...(value === undefined ? {} : { value }),
    }),
};
contextBridge.exposeInMainWorld("palPlugin", encodeBridgeApi(api));
ipcRenderer.on("pal.frontend.ping", () =>
  ipcRenderer.send("pal.frontend.pong"),
);

window.addEventListener("DOMContentLoaded", () => {
  // The host mounts an inert local bootstrap before assigning the surface binding.
  if (location.pathname.startsWith("/__pal_guest__/")) return;
  const focusStyle = document.createElement("style");
  focusStyle.textContent = focusRingReset;
  document.head.append(focusStyle);
  const call = (operation: string, input: unknown) =>
    ipcRenderer.invoke("pal.command.execute", {
      id: publicCommandId(operation),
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
