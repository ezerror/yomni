import { ipcRenderer } from "electron";
import type { PluginSurfaceApi } from "@yomni/contracts";

/** Shared native view adapter for application and existing host documents. */
export function createSurfaceApi(): PluginSurfaceApi {
  return {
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
        request: import("@yomni/contracts").NativeConversationRequest,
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
        value: Parameters<typeof listener>[0],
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
    resolvePanelPlacement: (requestId, placed) =>
      ipcRenderer.invoke("surfaces:panel-placement", { requestId, placed }),
    onOpenPanel: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: Parameters<typeof listener>[0],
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
        binding: import("@yomni/contracts").NativeComposerDraftBinding,
      ) => listener(binding);
      ipcRenderer.on("surfaces:focus-composer-draft", handler);
      return () =>
        ipcRenderer.removeListener("surfaces:focus-composer-draft", handler);
    },
    resizeGuide: (bounds) => ipcRenderer.send("surfaces:resize-guide", bounds),
    close: (id) => ipcRenderer.invoke("surfaces:close", id),
  };
}
