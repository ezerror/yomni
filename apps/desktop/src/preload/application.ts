import "./renderer-diagnostics";
import "./native-pointer";
import { encodeBridgeApi } from "./bridge-errors";
import { unwrapHostResult } from "@yomni/contracts";
import { createNativeMenuApi } from "./menu-api";
import { createPluginUiHostApi } from "./plugin-ui-api";
import { createSurfaceApi } from "./surface-api";
import { contextBridge, ipcRenderer } from "electron";
import { createFrontendServiceTransport } from "@yomni/plugin-sdk/frontend-services";
import type {
  ApplicationPlatform,
  PlatformWindowState,
} from "@yomni/contracts/platform-window";

const windowCall = (operation: string) =>
  ipcRenderer.invoke("yomni.application.window", { operation });
let closeSubscriptions = 0;
const api: ApplicationPlatform = {
  ui: createPluginUiHostApi(),
  panelMenu: createNativeMenuApi(),
  surfaces: createSurfaceApi(),
  services: createFrontendServiceTransport((operation, input) =>
    ipcRenderer
      .invoke(`yomni.application.service.${operation}`, input)
      .then(unwrapHostResult),
  ),
  window: {
    contentReady: () => ipcRenderer.send("yomni.application.content-ready"),
    onDelivery(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: import("@yomni/contracts/platform-window").PlatformWindowDelivery,
      ) => listener(value);
      ipcRenderer.on("yomni.application.delivery", receive);
      return () =>
        ipcRenderer.removeListener("yomni.application.delivery", receive);
    },
    respondDelivery: (id, result) =>
      ipcRenderer.invoke("yomni.application.delivery-response", { id, result }),
    input: () => ipcRenderer.invoke("yomni.application.input"),
    onInputChanged(listener) {
      const changed = (_event: Electron.IpcRendererEvent, value: unknown) =>
        listener(value);
      ipcRenderer.on("yomni.application.input.changed", changed);
      return () =>
        ipcRenderer.removeListener("yomni.application.input.changed", changed);
    },
    state: () => windowCall("state"),
    minimize: () => windowCall("minimize"),
    maximize: () => windowCall("maximize"),
    restore: () => windowCall("restore"),
    close: () => windowCall("close"),
    show: () => windowCall("show"),
    hide: () => windowCall("hide"),
    completeClose: (choice) =>
      ipcRenderer.invoke("yomni.application.close-choice", { choice }),
    setBadgeCount: (count, description) =>
      ipcRenderer.invoke("yomni.application.badge", {
        count,
        ...(description === undefined ? {} : { description }),
      }),
    onCloseRequested(listener) {
      const requested = () => listener();
      ipcRenderer.on("yomni.application.close-requested", requested);
      if (closeSubscriptions++ === 0)
        void ipcRenderer.invoke("yomni.application.close-listen", {
          active: true,
        });
      return () => {
        ipcRenderer.removeListener(
          "yomni.application.close-requested",
          requested,
        );
        if (--closeSubscriptions === 0)
          void ipcRenderer
            .invoke("yomni.application.close-listen", { active: false })
            .catch(() => {});
      };
    },
    zoom: () =>
      ipcRenderer.invoke("yomni.application.zoom", { operation: "read" }),
    setZoom: (value) =>
      ipcRenderer.invoke("yomni.application.zoom", {
        operation: "write",
        value,
      }),
    setAppearance: (input) =>
      ipcRenderer.invoke("yomni.application.appearance", input),
    onChanged(listener) {
      const changed = (
        _event: Electron.IpcRendererEvent,
        value: PlatformWindowState,
      ) => listener(value);
      ipcRenderer.on("yomni.application.window.changed", changed);
      return () =>
        ipcRenderer.removeListener("yomni.application.window.changed", changed);
    },
  },
  browserGuests: {
    attach: (id, contents) =>
      ipcRenderer.invoke("browser:guest-attach", { id, contents }),
    list: () => ipcRenderer.invoke("browser:guests"),
    onChanged(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: import("@yomni/contracts").BrowserGuestSnapshot,
      ) => listener(value);
      ipcRenderer.on("browser:guests-changed", receive);
      return () =>
        ipcRenderer.removeListener("browser:guests-changed", receive);
    },
  },
  tray: {
    set: (input) =>
      ipcRenderer.invoke("yomni.application.tray", { operation: "set", input }),
    clear: () =>
      ipcRenderer.invoke("yomni.application.tray", { operation: "clear" }),
    onActivate(listener) {
      const receive = () => listener();
      ipcRenderer.on("yomni.application.tray.activate", receive);
      return () =>
        ipcRenderer.removeListener("yomni.application.tray.activate", receive);
    },
    onAction(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: { id: string },
      ) => listener(value);
      ipcRenderer.on("yomni.application.tray.action", receive);
      return () =>
        ipcRenderer.removeListener("yomni.application.tray.action", receive);
    },
  },
  clipboard: {
    readText: () =>
      ipcRenderer.invoke("yomni.application.clipboard", {
        operation: "readText",
      }),
    writeText: (text) =>
      ipcRenderer.invoke("yomni.application.clipboard", {
        operation: "writeText",
        text,
      }),
  },
  overlays: {
    open: (input) =>
      ipcRenderer.invoke("yomni.application.overlay", {
        operation: "open",
        input,
      }),
    layout: (id, input) =>
      ipcRenderer.invoke("yomni.application.overlay", {
        operation: "layout",
        id,
        input,
      }),
    setInput: (id, input) =>
      ipcRenderer.invoke("yomni.application.overlay", {
        operation: "input",
        id,
        input,
      }),
    close: (id) =>
      ipcRenderer.invoke("yomni.application.overlay", {
        operation: "close",
        id,
      }),
    onOutsidePointer(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: { id: string },
      ) => listener(value);
      ipcRenderer.on("yomni.application.overlay.outside", receive);
      return () =>
        ipcRenderer.removeListener(
          "yomni.application.overlay.outside",
          receive,
        );
    },
    onClosed(listener) {
      const changed = (
        _event: Electron.IpcRendererEvent,
        value: { id: string },
      ) => listener(value);
      ipcRenderer.on("yomni.application.overlay.closed", changed);
      return () =>
        ipcRenderer.removeListener("yomni.application.overlay.closed", changed);
    },
  },
  dialogs: {
    pickPaths: (input) =>
      ipcRenderer.invoke("yomni.application.dialog", {
        operation: "pickPaths",
        input,
      }),
    saveFile: (input) =>
      ipcRenderer.invoke("yomni.application.dialog", {
        operation: "saveFile",
        input,
      }),
  },
  systemTheme: {
    current: () => ipcRenderer.invoke("yomni.application.system-theme"),
    onChanged(listener) {
      const changed = (
        _event: Electron.IpcRendererEvent,
        theme: "light" | "dark",
      ) => listener(theme);
      ipcRenderer.on("yomni.application.system-theme.changed", changed);
      return () =>
        ipcRenderer.removeListener(
          "yomni.application.system-theme.changed",
          changed,
        );
    },
  },
  info: () => ipcRenderer.invoke("yomni.application.info"),
};
contextBridge.exposeInMainWorld("yomniPlatform", encodeBridgeApi(api));
