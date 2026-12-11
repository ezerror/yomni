import { browserLoopbackTarget, type PanelMenuRequest, type PluginFrontendApi } from "@yomni/contracts";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import type { Terminal } from "@xterm/xterm";
import { readUiThemeTokens } from "@yomni/ui/provider";
import { terminalReferenceFocusCommand } from "../shared/terminal-reference";
import type { TerminalLinkTarget } from "./terminal-links";

export type TerminalLinkApi = Pick<PluginFrontendApi, "command" | "toast"> & {
  menu?: {
    show(request: PanelMenuRequest): Promise<string | null>;
    dismiss(): void;
  };
};

export function terminalLinkClickBehavior(
  value: unknown,
  fallback: "actions" | "open" = "actions",
): "actions" | "open" | "none" {
  return value === "actions" || value === "open" || value === "none" ? value : fallback;
}

export interface TerminalBrowserPreference {
  openInYomni: boolean;
  shiftOpensOther: boolean;
}

export function terminalBrowserDestinations(available: boolean, preference: TerminalBrowserPreference) {
  const primary = available && preference.openInYomni ? "browser" : "systemBrowser";
  const alternate = available && primary === "systemBrowser" && preference.shiftOpensOther
    ? "browser" : "systemBrowser";
  return { primary, alternate };
}

export function terminalLinkDirectClick(event: MouseEvent) {
  return navigator.platform.startsWith("Mac") ? event.metaKey : event.ctrlKey;
}

export function terminalPrimaryLinkClick(event: MouseEvent, behavior: ReturnType<typeof terminalLinkClickBehavior>) {
  return event.button === 0 && !event.altKey && (
    terminalLinkDirectClick(event) ||
    (!event.shiftKey && !event.ctrlKey && !event.metaKey && behavior !== "none")
  );
}

const labels = {
  en: {
    browser: "Open in Yomni",
    systemBrowser: "Open in system browser",
    editor: "Open file",
    preview: "Preview HTML",
    systemFile: "Open with default app",
    folder: "Open folder",
    browseFolder: "Browse folder in Yomni",
    containingFolder: "Open containing folder",
    terminal: "Focus terminal",
    terminalMissing: "Could not focus this terminal. Check that it is still open in this workspace.",
    copyReference: "Copy reference",
    copy: "Copy link",
    copyPath: "Copy path",
    failed: "Could not open the link. Check the address and try again.",
    remoteBrowserFailed: "Could not open the remote page. Check the SSH connection and remote port, then try again.",
    missing: "File or folder not found. Check the path and try again.",
    copyFailed: "Could not copy the link. Try again.",
  },
  zh: {
    browser: "在 Yomni 中打开",
    systemBrowser: "在系统浏览器中打开",
    editor: "打开文件",
    preview: "预览 HTML",
    systemFile: "使用默认应用打开",
    folder: "打开文件夹",
    browseFolder: "在 Yomni 中浏览文件夹",
    containingFolder: "打开所在文件夹",
    terminal: "切换到终端",
    terminalMissing: "无法切换到该终端，请确认它仍在当前工作区中打开。",
    copyReference: "复制引用",
    copy: "复制链接",
    copyPath: "复制路径",
    failed: "无法打开链接，请检查地址后重试。",
    remoteBrowserFailed: "无法打开远程网页，请检查 SSH 连接和远端端口后重试。",
    missing: "找不到文件或文件夹，请检查路径后重试。",
    copyFailed: "无法复制链接，请重试。",
  },
};

export function createTerminalLinkActions(
  terminal: Terminal,
  api: TerminalLinkApi,
  clipboard: Pick<ApplicationPlatform["clipboard"], "writeText">,
  scope: (row?: number, column?: number) => {
    tabId: string;
    cwd?: string;
    terminalDirectory?: string;
    locale: string;
    clickBehavior: ReturnType<typeof terminalLinkClickBehavior>;
    middleClickBehavior: ReturnType<typeof terminalLinkClickBehavior>;
    browserPreference: TerminalBrowserPreference;
  } | undefined,
) {
  let revision = 0;
  let menuOpen = false;
  const dismiss = () => {
    revision++;
    if (menuOpen) api.menu?.dismiss();
    menuOpen = false;
  };
  return {
    dismiss,
    async activate(event: MouseEvent, target: TerminalLinkTarget, row?: number, claim?: () => void, column?: number) {
      const current = scope(row, column);
      const middle = event.type === "auxclick" && event.button === 1 && target.kind === "web";
      if (!current || (event.button !== 0 && !middle) || event.altKey || terminal.hasSelection()) return;
      const direct = !middle && terminalLinkDirectClick(event);
      const behavior = middle ? current.middleClickBehavior : current.clickBehavior;
      if (middle
        ? event.shiftKey || event.ctrlKey || event.metaKey || behavior === "none"
        : !terminalPrimaryLinkClick(event, behavior)) return;
      claim?.();
      event.preventDefault();
      dismiss();
      const request = revision;
      const t = current.locale.startsWith("zh") ? labels.zh : labels.en;
      const notify = (text: string) => api.toast.show({ text, level: "error" }).catch(() => {});
      const copy = async (text: string) => {
        try {
          await clipboard.writeText(text);
        } catch {
          await notify(t.copyFailed);
        }
      };
      const items: PanelMenuRequest["items"] = [];
      const actions = new Map<string, () => Promise<unknown>>();
      const add = (id: string, label: string, run: () => Promise<unknown>) => {
        items.push({ id, label });
        actions.set(id, run);
      };
      const checkOpened = (result: unknown) => {
        if ((result as { opened?: boolean } | null)?.opened === false)
          throw new Error("Link destination unavailable");
        return result;
      };
      let primary = "";
      let alternate = "";
      let failure = t.failed;
      try {
        if (target.kind === "web") {
          const { url } = target;
          if (current.terminalDirectory?.startsWith("ssh://") && browserLoopbackTarget(new URL(url)))
            failure = t.remoteBrowserFailed;
          const available = await api.command.isAvailable("yomni.host.browser.open");
          const destination = terminalBrowserDestinations(available, current.browserPreference);
          const inApp = () => add("browser", t.browser, () =>
            api.command.execute("yomni.terminal.link", { tabId: current.tabId, action: "browser", url }).then(checkOpened));
          const inSystem = () => add("systemBrowser", t.systemBrowser, () =>
            api.command.execute("yomni.terminal.link", { tabId: current.tabId, action: "system", url }).then(checkOpened));
          if (destination.primary === "browser") {
            inApp();
            inSystem();
          } else {
            inSystem();
            if (available) inApp();
          }
          add("copy", t.copy, () => copy(url));
          ({ primary, alternate } = destination);
        } else if (target.kind === "terminal") {
          const { reference } = target;
          failure = t.terminalMissing;
          add("terminal", t.terminal, () => api.command.execute(terminalReferenceFocusCommand, {
            source: { tabId: current.tabId }, reference,
          }).then(checkOpened));
          add("copyReference", t.copyReference, () => copy(reference));
          primary = alternate = "terminal";
        } else {
          const input = { tabId: current.tabId, cwd: current.cwd, path: target.location.path };
          const file = (await api.command.execute("yomni.terminal.link", {
            ...input, action: "resolve",
          })) as {
            path: string;
            kind: "file" | "directory";
            copyPath: string;
            containingFolder?: string;
          } | null;
          if (request !== revision) return;
          if (!file) {
            await notify(t.missing);
            return;
          }
          const system = (path = file.path) => api.command.execute("yomni.terminal.link", {
            tabId: current.tabId, path, action: "system",
          });
          const openFile = (location: import("@yomni/contracts").OpenFileInput) =>
            api.command.execute("yomni.files.open", { ...location, preferOwningWorktree: true }).then(checkOpened);
          const browse = (path: string) => openFile({ path });
          const remote = file.path.startsWith("ssh://");
          if (file.kind === "directory") {
            add("folder", t.folder, remote ? () => browse(file.path) : system);
            if (!remote) add("browseFolder", t.browseFolder, () => browse(file.path));
            primary = remote ? "folder" : "browseFolder";
            alternate = "folder";
          } else {
            const location = { ...target.location, path: file.path };
            add("editor", t.editor, () => openFile(location));
            primary = alternate = "editor";
            if (!remote) {
              add("systemFile", t.systemFile, system);
              alternate = "systemFile";
            }
            if (/\.html?$/i.test(file.path)) {
              add("preview", t.preview, () => openFile({ path: file.path, preview: true }));
              if (!remote && !location.line) primary = "systemFile";
              alternate = "preview";
            }
            const folder = file.containingFolder;
            if (folder) add("containingFolder", t.containingFolder, remote
              ? () => browse(folder)
              : () => system(folder));
          }
          add("copyPath", t.copyPath, () => copy(file.copyPath));
        }
        if (request !== revision) return;
        if (direct || behavior === "open" || !api.menu) {
          await actions.get(direct && event.shiftKey ? alternate : primary)?.();
          return;
        }
        menuOpen = true;
        const action = await api.menu.show({
          x: event.clientX,
          y: event.clientY,
          items,
          tokens: terminal.element ? readUiThemeTokens(terminal.element) : undefined,
        });
        if (request !== revision) return;
        terminal.focus();
        if (action) await actions.get(action)?.();
      } catch {
        if (request === revision) await notify(failure);
      } finally {
        if (request === revision) menuOpen = false;
      }
    },
  };
}
