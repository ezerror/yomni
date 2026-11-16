import { contextBridge, ipcRenderer } from "electron";
import { installChromeStoreBindings } from "./chrome-store-bindings";

/** Only the store's top-level document receives its narrow compatibility API. */
export function installBrowserChromeStore(): void {
  if (
    window !== window.top ||
    location.origin !== "https://chromewebstore.google.com"
  )
    return;
  let gesture = 0;
  const record = (event: Event) => {
    if (!event.isTrusted) return;
    if (event instanceof KeyboardEvent && !["Enter", " "].includes(event.key))
      return;
    gesture = Date.now();
    ipcRenderer.send("browser:store-gesture");
  };
  document.addEventListener("click", record, true);
  document.addEventListener("keydown", record, true);
  contextBridge.exposeInMainWorld("__yomniChromeStore", {
    call: async (method: string, value?: unknown) => {
      if (["begin", "uninstall", "enable"].includes(method)) {
        if (Date.now() - gesture > 5000)
          return { ok: false, error: "请点击商店按钮后重试。" };
        gesture = 0;
      }
      return ipcRenderer.invoke("browser:chrome-store", { method, value });
    },
    listen: (callback: (event: string, value: unknown) => void) => {
      ipcRenderer.on(
        "browser:store-changed",
        (_event, name: string, value: unknown) => callback(name, value),
      );
    },
  });
  contextBridge.executeInMainWorld({ func: installChromeStoreBindings });
}
