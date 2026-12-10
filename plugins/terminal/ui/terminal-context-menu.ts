import type { Terminal } from "@xterm/xterm";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { readUiThemeTokens } from "@yomni/ui/provider";
import type { TerminalLinkApi } from "./terminal-link-actions";
import { terminalContextText } from "./terminal-context-text";

const labels = {
  en: {
    copy: "Copy",
    paste: "Paste",
    selectAll: "Select All",
    copyContext: "Copy Terminal Context",
    find: "Find in Terminal",
    clear: "Clear Scrollback",
    empty: "There is no terminal output to copy.",
    copiedContext: "Terminal context copied.",
    copyFailed: "Could not copy. Try again.",
    pasteFailed: "Could not paste. Try the keyboard shortcut.",
  },
  zh: {
    copy: "复制",
    paste: "粘贴",
    selectAll: "全选",
    copyContext: "复制终端上下文",
    find: "在终端中查找",
    clear: "清除终端滚动历史",
    empty: "当前终端没有可复制的输出。",
    copiedContext: "已复制终端上下文。",
    copyFailed: "复制失败，请重试。",
    pasteFailed: "无法粘贴，请使用键盘快捷键。",
  },
};

export function createTerminalContextMenu(
  terminal: Terminal,
  api: Pick<TerminalLinkApi, "menu" | "toast">,
  clipboard: ApplicationPlatform["clipboard"],
  options: {
    locale(): string;
    available(): boolean;
    canPaste(): boolean;
    paste(text: string): void;
    find(): void;
    canClear(): boolean;
    clear(): void;
    beforeOpen(): void;
  },
) {
  let revision = 0;
  let open = false;
  const strings = () => options.locale().startsWith("zh") ? labels.zh : labels.en;
  const notify = (text: string, level: "error" | "info" | "success") =>
    api.toast.show({ text, level }).catch(() => {});
  async function copy(text: string) {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      await notify(strings().copyFailed, "error");
      return false;
    }
  }
  async function paste(request: number) {
    if (!options.canPaste()) return;
    try {
      const text = await clipboard.readText();
      if (text && request === revision && options.canPaste()) options.paste(text);
    } catch {
      if (request === revision) await notify(strings().pasteFailed, "error");
    }
  }
  return {
    copy,
    async copyOrPaste() {
      if (!options.available()) return;
      options.beforeOpen();
      if (open) api.menu?.dismiss();
      open = false;
      const request = ++revision;
      terminal.focus();
      const selection = terminal.getSelection();
      if (!selection) {
        await paste(request);
      } else if (await copy(selection) && request === revision &&
        options.available() && terminal.getSelection() === selection) {
        terminal.clearSelection();
      }
    },
    dismiss() {
      revision++;
      if (open) api.menu?.dismiss();
      open = false;
    },
    async show(x: number, y: number, keyboard = false) {
      const menu = api.menu;
      if (!menu || !options.available()) return;
      options.beforeOpen();
      const request = ++revision;
      open = true;
      const t = strings();
      const selection = terminal.getSelection();
      try {
        const action = await menu.show({
          x, y,
          variant: "context",
          width: 168,
          tokens: terminal.element ? readUiThemeTokens(terminal.element) : undefined,
          items: [
            { id: "copy", label: t.copy, disabled: !selection },
            { id: "paste", label: t.paste, disabled: !options.canPaste() },
            { id: "selectAll", label: t.selectAll },
            { id: "separator", label: "", separator: true },
            { id: "copyContext", label: t.copyContext },
            { id: "find", label: t.find },
            { id: "clear", label: t.clear, disabled: !options.canClear() },
          ],
        });
        if (request !== revision || !options.available()) return;
        if (action || keyboard) terminal.focus();
        switch (action) {
          case "copy":
            if (selection) await copy(selection);
            break;
          case "paste":
            await paste(request);
            break;
          case "selectAll":
            terminal.selectAll();
            break;
          case "copyContext": {
            const text = terminalContextText(terminal);
            if (!text) await notify(t.empty, "info");
            else if (await copy(text)) await notify(t.copiedContext, "success");
            break;
          }
          case "find":
            options.find();
            break;
          case "clear":
            if (options.canClear()) options.clear();
            break;
        }
      } finally {
        if (request === revision) open = false;
      }
    },
  };
}
