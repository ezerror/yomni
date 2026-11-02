import "./native-pointer";
import { ipcRenderer } from "electron";
import { installBrowserAnnotations } from "./browser-annotations";
import { installBrowserChromeStore } from "./browser-chrome-store";

installBrowserAnnotations();
installBrowserChromeStore();

// Electron webview target=_blank clicks do not consistently reach windowOpenHandler.
// Relay trusted user link activations only; remote documents get no host API.
window.addEventListener(
  "DOMContentLoaded",
  () => {
    const open = (event: MouseEvent) => {
      if (!event.isTrusted || event.defaultPrevented || event.button > 1)
        return;
      const anchor =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (
        !(anchor instanceof HTMLAnchorElement) ||
        anchor.hasAttribute("download")
      )
        return;
      const background = event.button === 1 || event.ctrlKey || event.metaKey;
      if (!background && anchor.target.toLowerCase() !== "_blank") return;
      try {
        const url = new URL(anchor.href);
        if (
          !["http:", "https:"].includes(url.protocol) ||
          url.href.length > 4000 ||
          url.username ||
          url.password
        )
          return;
        event.preventDefault();
        ipcRenderer.send("browser:guest-open-link", {
          url: url.href,
          background,
        });
      } catch {
        /* Non-web links keep their normal policy handling. */
      }
    };
    document.addEventListener("click", open, true);
    document.addEventListener("auxclick", open, true);
  },
  { once: true },
);
