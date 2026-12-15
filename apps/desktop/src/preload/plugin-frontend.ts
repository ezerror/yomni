import { unwrapHostResult } from "@yomni/contracts";
import "./renderer-diagnostics";
import { encodeBridgeApi } from "./bridge-errors";
import "./native-pointer";
import { publicCommandId } from "@yomni/contracts";
import { isFrontendCommand } from "@yomni/contracts";
import {
  focusRingReset,
  publicDialogStyles,
} from "@yomni/ui/public-dialog-styles";
import { createPublicCapabilities } from "@yomni/plugin-sdk/public-capabilities";
import { mountPublicInteractions } from "@yomni/plugin-sdk/public-interaction-view";
import { createSlotsApi } from "@yomni/plugin-sdk/slots";
import { createFrontendServiceTransport } from "@yomni/plugin-sdk/frontend-services";
import { contextBridge, ipcRenderer } from "electron";
import type { PluginFrontendApi } from "@yomni/contracts";
// Deliberately not the application preload: no raw IPC, files, credentials or approval API.
let bindingEpoch = 0;
const invokeFrontend = (id: string, ...args: unknown[]) =>
  isFrontendCommand(id)
    ? ipcRenderer.invoke("yomni.command.execute", {
        id,
        input: { args },
        epoch: bindingEpoch,
      })
    : ipcRenderer.invoke(id, ...args);
const workspaceListeners = new Set<
  (binding: { active: boolean; projectId: string; sessionId: string }) => void
>();
ipcRenderer.on("yomni.frontend.workspace-changed", (_event, binding) => {
  bindingEpoch = binding.epoch;
  for (const listener of workspaceListeners) listener(binding);
});
const api: PluginFrontendApi = {
  services: createFrontendServiceTransport((operation, input) =>
    ipcRenderer
      .invoke(`yomni.service.${operation}`, {
        ...(input as object),
        epoch: bindingEpoch,
      })
      .then(unwrapHostResult),
  ),
  ...createPublicCapabilities(
    (operation, input) =>
      ipcRenderer.invoke("yomni.command.execute", {
        id: publicCommandId(operation),
        input,
        epoch: bindingEpoch,
      }),
    (listener) => {
      const handler = () => listener();
      ipcRenderer.on("yomni.frontend.changed", handler);
      workspaceListeners.add(handler);
      return () => {
        ipcRenderer.removeListener("yomni.frontend.changed", handler);
        workspaceListeners.delete(handler);
      };
    },
  ),
  slots: createSlotsApi(
    (request) =>
      invokeFrontend("yomni.frontend.slots", {
        request,
        epoch: bindingEpoch,
      }).then(unwrapHostResult),
    (listener) => {
      const changed = () => listener();
      ipcRenderer.on("yomni.frontend.changed", changed);
      workspaceListeners.add(changed);
      return () => {
        ipcRenderer.removeListener("yomni.frontend.changed", changed);
        workspaceListeners.delete(changed);
      };
    },
  ),
  providers: {
    isAvailable: (id, version = 1) =>
      invokeFrontend("yomni.frontend.providers", {
        operation: "available",
        id,
        version,
        epoch: bindingEpoch,
      }),
    execute: (id, input, version = 1) =>
      invokeFrontend("yomni.frontend.providers", {
        operation: "execute",
        id,
        version,
        input,
        epoch: bindingEpoch,
      }),
    onChanged(listener) {
      const handler = () => listener();
      ipcRenderer.on("yomni.frontend.changed", handler);
      workspaceListeners.add(handler);
      return () => {
        ipcRenderer.removeListener("yomni.frontend.changed", handler);
        workspaceListeners.delete(handler);
      };
    },
  },
  command: {
    onChanged(listener) {
      const handler = () => listener();
      ipcRenderer.on("yomni.frontend.changed", handler);
      workspaceListeners.add(handler);
      return () => {
        ipcRenderer.removeListener("yomni.frontend.changed", handler);
        workspaceListeners.delete(handler);
      };
    },
    isAvailable: (id) =>
      ipcRenderer.invoke("yomni.command.isAvailable", {
        id,
        epoch: bindingEpoch,
      }),
    execute: (id, input) =>
      ipcRenderer.invoke("yomni.command.execute", {
        id,
        input,
        epoch: bindingEpoch,
      }),
  },
  context: {
    get: () => invokeFrontend("yomni.frontend.context", bindingEpoch),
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
  listModels: () => invokeFrontend("yomni.frontend.list-models"),
  pickWorkspaceDirectory: () =>
    invokeFrontend("yomni.frontend.pick-workspace-directory"),
  requestConversation: (input) =>
    invokeFrontend("yomni.frontend.request-conversation", input),
  focusComposerDraft: (input) =>
    invokeFrontend("yomni.frontend.focus-composer-draft", input),
  layoutComposerDraft: async () => {
    throw new Error("Native composer slots require an opaque workbench frame");
  },
  materials: {
    upload: (files) => invokeFrontend("yomni.frontend.materials-upload", files),
    resolve: (ids) => invokeFrontend("yomni.frontend.materials-resolve", ids),
    extract: (id) => invokeFrontend("yomni.frontend.materials-extract", id),
  },
  openSettings: (page) => invokeFrontend("yomni.frontend.open-settings", page),
  openConversation: (sessionId, messageId) =>
    invokeFrontend(
      "yomni.frontend.open-conversation",
      messageId === undefined ? sessionId : { sessionId, messageId },
    ),
  focusConversationMessage: (messageId, sessionId, mode) =>
    ipcRenderer.invoke(
      "yomni.frontend.focus-conversation-message",
      messageId,
      sessionId,
      mode,
    ),
  extractConversationAttachment: (sessionId, messageId, attachmentId) =>
    invokeFrontend("yomni.frontend.extract-conversation-attachment", {
      sessionId,
      messageId,
      attachmentId,
    }),
  ready: () => invokeFrontend("yomni.frontend.ready"),
  settings: {
    read: () => invokeFrontend("yomni.frontend.settings", "read", {}),
    save: (revision, overrides) =>
      invokeFrontend("yomni.frontend.settings", "save", {
        revision,
        overrides,
      }),
    pickFile: () => invokeFrontend("yomni.frontend.settings", "pickFile"),
  },
  openPanel: (id, resource) =>
    invokeFrontend("yomni.frontend.open-panel", id, resource),
  openFile: (path) => invokeFrontend("yomni.frontend.open-file", path),
  copyText: (text) => invokeFrontend("yomni.frontend.copy-text", text),
  webPreview: {
    capture: () => invokeFrontend("yomni.frontend.web-capture"),
    command: (command) => invokeFrontend("yomni.frontend.web-command", command),
    layout: (bounds) => invokeFrontend("yomni.frontend.web-layout", bounds),
    onChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: import("@yomni/contracts").WebPreviewState,
      ) => listener(state);
      ipcRenderer.on("yomni.frontend.web-changed", handler);
      return () => {
        ipcRenderer.removeListener("yomni.frontend.web-changed", handler);
      };
    },
  },
  terminal: {
    attach: () => invokeFrontend("yomni.frontend.terminal-attach"),
    write: (id, data) =>
      invokeFrontend("yomni.frontend.terminal-write", { id, data }),
    resize: (id, cols, rows) =>
      invokeFrontend("yomni.frontend.terminal-resize", { id, cols, rows }),
    close: (id) => invokeFrontend("yomni.frontend.terminal-close", { id }),
    onOutput: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@yomni/contracts").TerminalOutputEvent,
      ) => listener(value);
      ipcRenderer.on("yomni.frontend.terminal-output", handler);
      return () =>
        ipcRenderer.removeListener("yomni.frontend.terminal-output", handler);
    },
    onExit: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: import("@yomni/contracts").TerminalExitEvent,
      ) => listener(value);
      ipcRenderer.on("yomni.frontend.terminal-exit", handler);
      return () =>
        ipcRenderer.removeListener("yomni.frontend.terminal-exit", handler);
    },
  },
  onChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("yomni.frontend.changed", handler);
    workspaceListeners.add(handler);
    return () => {
      ipcRenderer.removeListener("yomni.frontend.changed", handler);
      workspaceListeners.delete(handler);
    };
  },
  onThemeChanged: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      theme: import("@yomni/contracts").PluginSurfaceTheme,
    ) => listener(theme);
    ipcRenderer.on("yomni.frontend.theme-changed", handler);
    return () =>
      ipcRenderer.removeListener("yomni.frontend.theme-changed", handler);
  },
  snapshot: () => invokeFrontend("yomni.frontend.snapshot", bindingEpoch),
  action: (id, value) =>
    invokeFrontend("yomni.frontend.action", {
      id,
      epoch: bindingEpoch,
      ...(value === undefined ? {} : { value }),
    }),
};
contextBridge.exposeInMainWorld("yomniPlugin", encodeBridgeApi(api));
ipcRenderer.on("yomni.frontend.ping", () =>
  ipcRenderer.send("yomni.frontend.pong"),
);

window.addEventListener("DOMContentLoaded", () => {
  // The host mounts an inert local bootstrap before assigning the surface binding.
  if (location.pathname.startsWith("/__yomni_guest__/")) return;
  const focusStyle = document.createElement("style");
  focusStyle.textContent = focusRingReset;
  document.head.append(focusStyle);
  const call = (operation: string, input: unknown) =>
    ipcRenderer.invoke("yomni.command.execute", {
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
