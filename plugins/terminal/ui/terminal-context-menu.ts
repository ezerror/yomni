import type { Terminal } from "@xterm/xterm";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import type { ComposerDraftEditResult } from "@yomni/contracts/composer-drafts";
import type { PluginFrontendApi } from "@yomni/contracts";
import { readUiThemeTokens } from "@yomni/ui/provider";
import type { TerminalLinkApi } from "./terminal-link-actions";
import { terminalContextText } from "./terminal-context-text";
import type { QuickCommand, QuickCommandList } from "../shared/quick-commands";

const labels = {
  en: {
    copy: "Copy",
    addToChat: "Add to Chat Draft",
    selectionSource: "Terminal output",
    selectionAdded: "Added to the conversation draft.",
    selectionTooLong: "Choose a shorter terminal selection.",
    selectionFailed: "Could not add to the draft. Open the conversation and try again.",
    paste: "Paste",
    selectAll: "Select All",
    copyContext: "Copy Terminal Context",
    copyReference: "Copy Terminal Reference",
    find: "Find in Terminal",
    split: "Split Terminal",
    splitRight: "Split Right",
    splitDown: "Split Down",
    splitFailed: "Could not split the terminal. Check its working directory and try again.",
    restart: "Restart Terminal",
    keep: "Keep After Restart",
    release: "Close on App Exit",
    kept: "This shell will keep running. Reopen this panel after restarting Yomni.",
    released: "This shell will close when Yomni exits.",
    retentionFailed: "Could not change this terminal. Check your account and local storage, then try again.",
    restartFailed: "Could not restart the shell. Check that its directory and shell are still available.",
    clear: "Clear Scrollback",
    quickCommands: "Quick Commands",
    manageQuickCommands: "Manage Quick Commands…",
    runQuickCommand: (label: string) => `Run ${label}`,
    insertQuickCommand: (label: string) => `Insert ${label}`,
    runQuickCommandInNew: "Run in New Terminal",
    quickCommandNewFailed: "Could not run the command in a new terminal. Check the shell setting and try again.",
    empty: "There is no terminal output to copy.",
    copiedContext: "Terminal context copied.",
    copiedReference: "Terminal reference copied.",
    copyFailed: "Could not copy. Try again.",
    pasteFailed: "Could not paste. Try the keyboard shortcut.",
  },
  zh: {
    copy: "复制",
    addToChat: "添加到聊天草稿",
    selectionSource: "终端输出",
    selectionAdded: "已添加到会话草稿。",
    selectionTooLong: "请选择较短的终端文本。",
    selectionFailed: "无法添加到草稿。请打开对应会话后重试。",
    paste: "粘贴",
    selectAll: "全选",
    copyContext: "复制终端上下文",
    copyReference: "复制终端引用",
    find: "在终端中查找",
    split: "拆分终端",
    splitRight: "向右拆分",
    splitDown: "向下拆分",
    splitFailed: "无法拆分终端。请检查终端的当前目录后重试。",
    restart: "重启终端",
    keep: "重启后保留终端",
    release: "退出时关闭终端",
    kept: "终端将继续运行。重启 Yomni 后重新打开此面板即可接回。",
    released: "退出 Yomni 时将关闭此终端。",
    retentionFailed: "未能更改此终端的保留设置，请检查账号和本地存储后重试。",
    restartFailed: "无法重启终端。请确认原来的目录和 Shell 仍可用。",
    clear: "清除终端滚动历史",
    quickCommands: "快捷命令",
    manageQuickCommands: "管理快捷命令…",
    runQuickCommand: (label: string) => `执行 ${label}`,
    insertQuickCommand: (label: string) => `填入 ${label}`,
    runQuickCommandInNew: "在新终端执行",
    quickCommandNewFailed: "无法在新终端执行命令。请检查终端 Shell 设置后重试。",
    empty: "当前终端没有可复制的输出。",
    copiedContext: "已复制终端上下文。",
    copiedReference: "已复制终端引用。",
    copyFailed: "复制失败，请重试。",
    pasteFailed: "无法粘贴，请使用键盘快捷键。",
  },
};

const maxDraftLength = 96_000;
const quickCommandPrefix = "quick-command:";
const newQuickCommandPrefix = "new-quick-command:";

export function createTerminalContextMenu(
  terminal: Terminal,
  api: Pick<TerminalLinkApi, "menu" | "toast"> & {
    services?: Pick<PluginFrontendApi["services"], "call">;
  },
  clipboard: ApplicationPlatform["clipboard"],
  options: {
    locale(): string;
    available(): boolean;
    selectionText(selection: string): string;
    terminalReference?(): string | undefined;
    canPaste(): boolean;
    paste(text: string): void;
    find(): void;
    split?(axis: "horizontal" | "vertical"): Promise<unknown>;
    canSplit?(): boolean;
    restart?(): Promise<unknown>;
    canRestart?(): boolean;
    retained?(): boolean | undefined;
    retain?(enabled: boolean): Promise<void>;
    canClear(): boolean;
    clear(): void;
    quickCommands?: {
      load(): Promise<QuickCommandList | undefined>;
      manage(list: QuickCommandList): void;
      canRun(): boolean;
      run(command: QuickCommand): void;
      runInNew(command: QuickCommand): Promise<unknown>;
    };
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
  const copySelection = (selection: string) => copy(options.selectionText(selection));
  async function addToChat(selection: string) {
    const services = api.services;
    if (!services || !selection.trim()) return;
    const t = strings();
    if (selection.length > maxDraftLength)
      return notify(t.selectionTooLong, "info");

    let fenceLength = 3;
    for (const run of selection.matchAll(/`+/g))
      fenceLength = Math.max(fenceLength, run[0].length + 1);
    const fence = "`".repeat(fenceLength);
    const text = `${t.selectionSource}\n\n${fence}\n${selection}${selection.endsWith("\n") ? "" : "\n"}${fence}`;
    if (text.length > maxDraftLength)
      return notify(t.selectionTooLong, "info");

    try {
      const result = await services.call<ComposerDraftEditResult>(
        "composerDraftEdits",
        "apply",
        { text },
      );
      if (result.status === "staged")
        await notify(t.selectionAdded, "success");
    } catch {
      await notify(t.selectionFailed, "error");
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
    copySelection,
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
      } else if (await copySelection(selection) && request === revision &&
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
      const reference = options.terminalReference?.();
      const retained = options.retained?.();
      try {
        const quick = options.quickCommands;
        const quickList = quick ? await quick.load().catch(() => undefined) : undefined;
        if (request !== revision || !options.available()) return;
        const commandItems = quickList?.commands.map((command) => ({
          id: quickCommandPrefix + command.id,
          label: command.appendEnter ? t.runQuickCommand(command.label) : t.insertQuickCommand(command.label),
          disabled: !quick?.canRun(),
        }));
        const action = await menu.show({
          x, y,
          variant: "context",
          width: options.locale().startsWith("zh") ? 168 : 208,
          tokens: terminal.element ? readUiThemeTokens(terminal.element) : undefined,
          items: [
            { id: "copy", label: t.copy, disabled: !selection },
            ...(api.services && selection.trim()
              ? [{ id: "addToChat", label: t.addToChat }]
              : []),
            { id: "paste", label: t.paste, disabled: !options.canPaste() },
            { id: "selectAll", label: t.selectAll },
            { id: "separator", label: "", separator: true },
            { id: "copyContext", label: t.copyContext },
            ...(reference ? [{ id: "copyReference", label: t.copyReference }] : []),
            { id: "find", label: t.find },
            ...(options.canSplit?.() ? [{
              id: "split",
              label: t.split,
              children: [
                { id: "splitRight", label: t.splitRight },
                { id: "splitDown", label: t.splitDown },
              ],
            }] : []),
            ...(options.canRestart?.() ? [{ id: "restart", label: t.restart }] : []),
            ...(retained !== undefined && options.retain ? [{
              id: "retain", label: retained ? t.release : t.keep,
            }] : []),
            ...(commandItems ? [{
              id: "quickCommands",
              label: t.quickCommands,
              children: [
                ...commandItems,
                { id: "manageQuickCommands", label: t.manageQuickCommands },
              ],
            }] : []),
            ...(quickList?.commands.length ? [{
              id: "newQuickCommands",
              label: t.runQuickCommandInNew,
              children: quickList.commands.map(({ id, label }) => ({ id: newQuickCommandPrefix + id, label })),
            }] : []),
            { id: "clear", label: t.clear, disabled: !options.canClear() },
          ],
        });
        if (request !== revision || !options.available()) return;
        if (action || keyboard) terminal.focus();
        switch (action) {
          case "copy":
            if (selection) await copySelection(selection);
            break;
          case "addToChat":
            await addToChat(options.selectionText(selection));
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
          case "copyReference":
            if (reference && options.terminalReference?.() === reference && await copy(reference))
              await notify(t.copiedReference, "success");
            break;
          case "find":
            options.find();
            break;
          case "splitRight":
          case "splitDown":
            if (options.canSplit?.())
              await options.split?.(action === "splitRight" ? "horizontal" : "vertical")
                .catch(() => notify(t.splitFailed, "error"));
            break;
          case "restart":
            if (options.canRestart?.())
              await options.restart?.().catch(() => notify(t.restartFailed, "error"));
            break;
          case "retain":
            if (retained !== undefined && options.retained?.() === retained && options.retain) {
              try {
                await options.retain(!retained);
                await notify(retained ? t.released : t.kept, "success");
              } catch {
                await notify(t.retentionFailed, "error");
              }
            }
            break;
          case "clear":
            if (options.canClear()) options.clear();
            break;
          case "manageQuickCommands":
            if (quickList) quick?.manage(quickList);
            break;
          default:
            if (action?.startsWith(newQuickCommandPrefix) && quick) {
              const command = quickList?.commands.find((item) => newQuickCommandPrefix + item.id === action);
              if (command) await quick.runInNew(command).catch(() => notify(t.quickCommandNewFailed, "error"));
            } else if (action?.startsWith(quickCommandPrefix) && quick?.canRun()) {
              const command = quickList?.commands.find((item) => quickCommandPrefix + item.id === action);
              if (command) quick.run(command);
            }
        }
      } finally {
        if (request === revision) open = false;
      }
    },
  };
}
