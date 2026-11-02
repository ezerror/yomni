import "./native-pointer";
import { unwrapHostResult } from "@anypal/contracts";
import { createNativeMenuApi } from "./menu-api";
import { createPluginUiHostApi } from "./plugin-ui-api";
import { createSurfaceApi } from "./surface-api";
import { contextBridge, ipcRenderer } from "electron";
import { createFrontendServiceTransport } from "@anypal/plugin-sdk/frontend-services";
import type {
  ApplicationPlatform,
  PlatformWindowState,
} from "@anypal/contracts/platform-window";

const windowCall = (operation: string) =>
  ipcRenderer.invoke("pal.application.window", { operation });
let closeSubscriptions = 0;
const api: ApplicationPlatform = {
  jumpList: {
    set: (groups) =>
      ipcRenderer.invoke("pal.application.jump-list", {
        operation: "set",
        groups,
      }),
    clear: () =>
      ipcRenderer.invoke("pal.application.jump-list", { operation: "clear" }),
  },
  ui: createPluginUiHostApi(),
  panelMenu: createNativeMenuApi(),
  surfaces: createSurfaceApi(),
  services: createFrontendServiceTransport((operation, input) =>
    ipcRenderer
      .invoke(`pal.application.service.${operation}`, input)
      .then(unwrapHostResult),
  ),
  window: {
    onDelivery(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: import("@anypal/contracts/platform-window").PlatformWindowDelivery,
      ) => listener(value);
      ipcRenderer.on("pal.application.delivery", receive);
      return () =>
        ipcRenderer.removeListener("pal.application.delivery", receive);
    },
    respondDelivery: (id, result) =>
      ipcRenderer.invoke("pal.application.delivery-response", { id, result }),
    input: () => ipcRenderer.invoke("pal.application.input"),
    onInputChanged(listener) {
      const changed = (_event: Electron.IpcRendererEvent, value: unknown) =>
        listener(value);
      ipcRenderer.on("pal.application.input.changed", changed);
      return () =>
        ipcRenderer.removeListener("pal.application.input.changed", changed);
    },
    state: () => windowCall("state"),
    minimize: () => windowCall("minimize"),
    maximize: () => windowCall("maximize"),
    restore: () => windowCall("restore"),
    close: () => windowCall("close"),
    show: () => windowCall("show"),
    hide: () => windowCall("hide"),
    completeClose: (choice) =>
      ipcRenderer.invoke("pal.application.close-choice", { choice }),
    setBadgeCount: (count, description) =>
      ipcRenderer.invoke("pal.application.badge", {
        count,
        ...(description === undefined ? {} : { description }),
      }),
    onCloseRequested(listener) {
      const requested = () => listener();
      ipcRenderer.on("pal.application.close-requested", requested);
      if (closeSubscriptions++ === 0)
        void ipcRenderer.invoke("pal.application.close-listen", {
          active: true,
        });
      return () => {
        ipcRenderer.removeListener(
          "pal.application.close-requested",
          requested,
        );
        if (--closeSubscriptions === 0)
          void ipcRenderer
            .invoke("pal.application.close-listen", { active: false })
            .catch(() => {});
      };
    },
    zoom: () =>
      ipcRenderer.invoke("pal.application.zoom", { operation: "read" }),
    setZoom: (value) =>
      ipcRenderer.invoke("pal.application.zoom", { operation: "write", value }),
    setAppearance: (input) =>
      ipcRenderer.invoke("pal.application.appearance", input),
    onChanged(listener) {
      const changed = (
        _event: Electron.IpcRendererEvent,
        value: PlatformWindowState,
      ) => listener(value);
      ipcRenderer.on("pal.application.window.changed", changed);
      return () =>
        ipcRenderer.removeListener("pal.application.window.changed", changed);
    },
  },
  browserGuests: {
    attach: (id, contents) =>
      ipcRenderer.invoke("browser:guest-attach", { id, contents }),
    list: () => ipcRenderer.invoke("browser:guests"),
    onChanged(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: import("@anypal/contracts").BrowserGuestSnapshot,
      ) => listener(value);
      ipcRenderer.on("browser:guests-changed", receive);
      return () =>
        ipcRenderer.removeListener("browser:guests-changed", receive);
    },
  },
  tray: {
    set: (input) =>
      ipcRenderer.invoke("pal.application.tray", { operation: "set", input }),
    clear: () =>
      ipcRenderer.invoke("pal.application.tray", { operation: "clear" }),
    onActivate(listener) {
      const receive = () => listener();
      ipcRenderer.on("pal.application.tray.activate", receive);
      return () =>
        ipcRenderer.removeListener("pal.application.tray.activate", receive);
    },
    onAction(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: { id: string },
      ) => listener(value);
      ipcRenderer.on("pal.application.tray.action", receive);
      return () =>
        ipcRenderer.removeListener("pal.application.tray.action", receive);
    },
  },
  clipboard: {
    readText: () =>
      ipcRenderer.invoke("pal.application.clipboard", {
        operation: "readText",
      }),
    writeText: (text) =>
      ipcRenderer.invoke("pal.application.clipboard", {
        operation: "writeText",
        text,
      }),
  },
  overlays: {
    open: (input) =>
      ipcRenderer.invoke("pal.application.overlay", {
        operation: "open",
        input,
      }),
    layout: (id, input) =>
      ipcRenderer.invoke("pal.application.overlay", {
        operation: "layout",
        id,
        input,
      }),
    setInput: (id, input) =>
      ipcRenderer.invoke("pal.application.overlay", {
        operation: "input",
        id,
        input,
      }),
    close: (id) =>
      ipcRenderer.invoke("pal.application.overlay", { operation: "close", id }),
    onOutsidePointer(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        value: { id: string },
      ) => listener(value);
      ipcRenderer.on("pal.application.overlay.outside", receive);
      return () =>
        ipcRenderer.removeListener("pal.application.overlay.outside", receive);
    },
    onClosed(listener) {
      const changed = (
        _event: Electron.IpcRendererEvent,
        value: { id: string },
      ) => listener(value);
      ipcRenderer.on("pal.application.overlay.closed", changed);
      return () =>
        ipcRenderer.removeListener("pal.application.overlay.closed", changed);
    },
  },
  dialogs: {
    pickPaths: (input) =>
      ipcRenderer.invoke("pal.application.dialog", {
        operation: "pickPaths",
        input,
      }),
    saveFile: (input) =>
      ipcRenderer.invoke("pal.application.dialog", {
        operation: "saveFile",
        input,
      }),
  },
  systemTheme: {
    current: () => ipcRenderer.invoke("pal.application.system-theme"),
    onChanged(listener) {
      const changed = (
        _event: Electron.IpcRendererEvent,
        theme: "light" | "dark",
      ) => listener(theme);
      ipcRenderer.on("pal.application.system-theme.changed", changed);
      return () =>
        ipcRenderer.removeListener(
          "pal.application.system-theme.changed",
          changed,
        );
    },
  },
  info: () => ipcRenderer.invoke("pal.application.info"),
};
contextBridge.exposeInMainWorld("palPlatform", api);
