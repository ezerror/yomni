import { clearTerminalScrollback, prepareTerminalReflow } from "@yomni/plugin-sdk/terminal-reflow";
import { bindTerminalInput } from "./terminal-replay-input";
import { monitorTerminalStartup, terminalStartupNotice } from "./terminal-startup";
import { usableTerminalLayout } from "./terminal-layout";
import { bindTerminalComposition } from "./terminal-composition";
import { createTerminalPaste, shiftEnterInput } from "./terminal-paste";
import { terminalHttpLinks, terminalOscTarget, terminalOutputLinks, type TerminalLinkTarget } from "./terminal-links";
import { createTerminalLinkActions, terminalLinkClickBehavior, terminalPrimaryLinkClick, type TerminalLinkApi } from "./terminal-link-actions";
import { terminalLinkMouse } from "./terminal-link-mouse";
import { TerminalLinkHint, type TerminalLinkHintData } from "./terminal-link-hint";
import { trackTerminalLinkDirectories } from "./terminal-link-directories";
import { TerminalFind, terminalFindShortcut } from "./terminal-find";
import { createTerminalContextMenu } from "./terminal-context-menu";
import { trimTerminalSelection } from "./terminal-selection-text";
import { TerminalQuickCommandsDialog } from "./terminal-quick-commands";
import { quickCommandInput, type QuickCommandChange, type QuickCommandList } from "../shared/quick-commands";
import { terminalReference } from "../shared/terminal-reference";
import { createTerminalScrollback, writeReplayFrame } from "./terminal-scrollback";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { createTerminalOscClipboard } from "./terminal-osc-clipboard";
import {
  streamDeliveryOf,
  TerminalStreamPosition,
} from "./terminal-stream-position";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import React from "react";
import { Button, UiProvider } from "@yomni/ui";
// @ts-expect-error Host renderer bundles CSS as text.
import css from "./terminal.css";
// @ts-expect-error Host renderer bundles CSS as text.
import xtermCss from "@xterm/xterm/css/xterm.css";
// @ts-expect-error Shared styles are embedded into the terminal ShadowRoot.
import uiCss from "@yomni/ui/host-styles.css";
// @ts-expect-error The host overlay mirrors shared menu styles from the terminal.
import menuCss from "@yomni/ui/menu.css";
import type {
  PanelWorkspaceApi,
  PluginFrontendApi,
  PluginSurfaceSnapshot,
} from "@yomni/contracts";
import type {
  TerminalOutputEvent,
  TerminalExitEvent,
} from "@yomni/plugin-sdk/desktop";
import { operationErrorDetail } from "@yomni/contracts";

function terminalTheme(theme: PluginSurfaceSnapshot["theme"]) {
  const light = theme?.mode === "light";
  return {
    background: theme?.colors?.page || "#101318",
    foreground: theme?.colors?.ink || "#e6e9ef",
    cursor: theme?.accent || "#e6e9ef",
    selectionBackground: theme?.colors?.soft || "#ffffff33",
    yellow: light ? "#806000" : undefined,
    brightYellow: light ? "#8a6500" : undefined,
  };
}

export default function TerminalPanel({
  api: panelApi,
  snapshot,
  active = true,
  overlayRoot,
}: {
  api: TerminalLinkApi & Pick<PluginFrontendApi, "services"> & {
    workspace?: PanelWorkspaceApi;
    terminal: Pick<
      PluginFrontendApi["terminal"],
      "attach" | "write" | "writeMotion" | "acknowledge" | "onOutput" | "onExit"
    >;
  };
  snapshot: PluginSurfaceSnapshot;
  active?: boolean;
  overlayRoot?: HTMLElement;
}) {
  const { clipboard } = useApplicationPlatform();
  // The host installs the overlay menu after the shadow root mounts and
  // updates web-preview visibility independently. Only a new terminal
  // stream should replace xterm. Read the current menu when it is opened.
  const menu = useRef(panelApi.menu);
  menu.current = panelApi.menu;
  const api = React.useMemo(() => ({
    command: panelApi.command,
    services: panelApi.services,
    workspace: panelApi.workspace,
    toast: panelApi.toast,
    terminal: panelApi.terminal,
    get menu() { return menu.current; },
  }), [panelApi.command, panelApi.services, panelApi.workspace, panelApi.toast, panelApi.terminal]);
  const element = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitOnActivation = useRef<(() => void) | undefined>(undefined);
  const linkActionsRef = useRef<ReturnType<typeof createTerminalLinkActions> | null>(null);
  const contextMenuRef = useRef<ReturnType<typeof createTerminalContextMenu> | null>(null);
  const linkHintControls = useRef<{ hold(): void; leave(): void; close(): void } | null>(null);
  const [linkHint, setLinkHint] = useState<TerminalLinkHintData | null>(null);
  const startupRef = useRef<ReturnType<typeof monitorTerminalStartup> | undefined>(undefined);
  const activeRef = useRef(active);
  activeRef.current = active;
  const localeRef = useRef(snapshot.locale);
  localeRef.current = snapshot.locale;
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [quickCommandsDialog, setQuickCommandsDialog] = useState<{
    initial: QuickCommandList;
    change(input: QuickCommandChange): Promise<QuickCommandList>;
    reload(): Promise<QuickCommandList>;
  } | null>(null);
  const [find, setFind] = useState<{
    addon: SearchAddon;
    initialQuery: string;
    focusRequest: number;
  } | null>(null);
  const themeRef = useRef(snapshot.theme);
  themeRef.current = snapshot.theme;
  const startup = snapshot?.view.data as
    | { kind?: "conversation"; tabId?: string; agentLaunch?: boolean; startupError?: string; newLaunchRequired?: boolean; restartable?: boolean; retained?: boolean; shiftEnter?: "escape-return" | "csi-u"; windowsInputRecords?: boolean; conpty?: boolean }
    | undefined;
  const startupError = startup?.startupError;
  const agentLaunch = startup?.agentLaunch === true;
  const shellControls = startup?.kind !== "conversation";
  const shiftEnter = startup?.shiftEnter;
  const conpty = startup?.conpty === true;
  const reflowPrompt = conpty && startup?.retained !== undefined;
  const windowsInputRecords = startup?.windowsInputRecords === true;
  const restartableRef = useRef(false);
  restartableRef.current = startup?.restartable === true;
  const retainedRef = useRef(startup?.retained);
  // A workspace checkpoint can re-render the old panel snapshot before the
  // host sends fresh metadata. Preserve an acknowledged toggle in that gap.
  useEffect(() => {
    retainedRef.current = startup?.retained;
  }, [startup?.tabId, startup?.retained]);
  const values =
    (snapshot?.view.data as { config?: Record<string, unknown> } | undefined)
      ?.config ?? {};
  const gpuRendering = values.gpuRendering !== false;
  const tuiClipboardRef = useRef(true);
  tuiClipboardRef.current = values.allowTuiClipboard !== false;
  const linkClickRef = useRef(terminalLinkClickBehavior(values.linkClickBehavior));
  linkClickRef.current = terminalLinkClickBehavior(values.linkClickBehavior);
  const middleLinkClickRef = useRef(terminalLinkClickBehavior(values.middleLinkClickBehavior, "open"));
  middleLinkClickRef.current = terminalLinkClickBehavior(values.middleLinkClickBehavior, "open");
  const browserPreference = {
    openInYomni: values.openWebLinksInYomni !== false,
    shiftOpensOther: values.shiftOpensOtherWebBrowser === true,
  };
  const browserPreferenceRef = useRef(browserPreference);
  browserPreferenceRef.current = browserPreference;
  const rightClickPasteRef = useRef(false);
  rightClickPasteRef.current = values.rightClickPaste === true;
  const copyOnSelectRef = useRef(false);
  copyOnSelectRef.current = values.copyOnSelect === true;
  const trimSelectionRef = useRef(true);
  trimSelectionRef.current = values.trimSelectionGutter !== false;
  useEffect(() => {
    const host = element.current;
    if (!host || !snapshot) return;
    const terminal = new Terminal({
      // The search addon uses xterm's decoration API to highlight matches.
      allowProposedApi: true,
      cursorBlink: true,
      convertEol: false,
      // Growing ConPTY's grid leaves scrollback in place. Only ordinary local
      // shells use the matching retained-screen policy for the cursor row.
      ...(conpty ? { windowsPty: { backend: "conpty" as const } } : {}),
      reflowCursorLine: reflowPrompt,
      fontFamily: String(
        values.fontFamily ?? "Cascadia Mono, Consolas, monospace",
      ),
      fontSize: Number(values.fontSize ?? 13),
      lineHeight: Number(values.lineHeight ?? 1.2),
      scrollback: Number(values.scrollback ?? 5000),
      screenReaderMode: values.screenReaderMode === true,
      scrollOnUserInput: values.scrollOnUserInput !== false,
      theme: terminalTheme(themeRef.current),
    });
    terminalRef.current = terminal;
    const fit = new FitAddon();
    const search = new SearchAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(search);
    terminal.open(host);
    const unbindComposition = bindTerminalComposition(terminal);
    const paste = createTerminalPaste(terminal, shiftEnter, windowsInputRecords);
    const stream = api.terminal;
    const monitor = agentLaunch && !startupError ? monitorTerminalStartup(
      terminal,
      (event) => void api.services?.call("diagnostics", "record", event).catch(() => {}),
      () => void api.toast.show({
        text: terminalStartupNotice(localeRef.current), level: "info",
      }).catch(() => {}),
    ) : undefined;
    startupRef.current = monitor;
    const observeVisibility = () => monitor?.active(activeRef.current && !document.hidden);
    if (monitor) {
      document.addEventListener("visibilitychange", observeVisibility);
      observeVisibility();
    }
    const commands = api.command;
    setError("");
    let id = "";
    let shell = "";
    let attachmentDirectory: string | undefined;
    const directories = trackTerminalLinkDirectories(terminal);
    const links = createTerminalLinkActions(terminal, api, clipboard, (row, column) =>
      id && activeRef.current ? {
        tabId: id,
        cwd: directories.at(row, column),
        terminalDirectory: attachmentDirectory,
        locale: localeRef.current,
        clickBehavior: linkClickRef.current,
        middleClickBehavior: middleLinkClickRef.current,
        browserPreference: browserPreferenceRef.current,
      } : undefined,
    );
    linkActionsRef.current = links;
    const linkMouse = terminalLinkMouse();
    const activateLink = (event: MouseEvent, target: TerminalLinkTarget, row?: number, column?: number) => {
      if (!linkMouse.isDrag(event))
        void links.activate(event, target, row, () => linkMouse.claim(event), column);
    };
    let hoveredLink: { target: TerminalLinkTarget; current?: () => boolean } | undefined;
    let hintTimer: ReturnType<typeof setTimeout> | undefined;
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;
    let hintRevision = 0;
    let overHint = false;
    const cancelHintTimers = () => {
      hintRevision++;
      clearTimeout(hintTimer);
      clearTimeout(leaveTimer);
    };
    const dismissHint = () => {
      overHint = false;
      cancelHintTimers();
      setLinkHint(null);
    };
    const leaveHint = () => {
      cancelHintTimers();
      if (!overHint) leaveTimer = setTimeout(() => setLinkHint(null), 240);
    };
    linkHintControls.current = {
      hold() { overHint = true; cancelHintTimers(); },
      leave() { overHint = false; leaveHint(); },
      close: dismissHint,
    };
    const hoverHint = (event: MouseEvent, target: TerminalLinkTarget, row?: number, current?: () => boolean, column?: number) => {
      hoveredLink = { target, current };
      leaveHint();
      if (!id || !activeRef.current || terminal.hasSelection()) return;
      const bounds = host.parentElement?.getBoundingClientRect();
      if (!bounds) return;
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      const revision = hintRevision;
      hintTimer = setTimeout(() => {
        const capability = target.kind === "web" ? commands.isAvailable("yomni.host.browser.open") : Promise.resolve(false);
        void capability.catch(() => false).then((inAppBrowser) => {
          if (revision !== hintRevision || stopped || !activeRef.current || current?.() === false) return;
          setLinkHint({
            target, directory: directories.at(row, column) ?? attachmentDirectory, x, y, inAppBrowser,
            remote: attachmentDirectory?.startsWith("ssh://") === true,
          });
        });
      }, 350);
    };
    const urlPointer = {
      hover(event: MouseEvent, uri: string, current?: () => boolean) {
        const target = terminalOscTarget(uri);
        hoveredLink = undefined;
        if (target) hoverHint(event, target, undefined, current);
      },
      leave() { hoveredLink = undefined; leaveHint(); },
    };
    terminal.options.linkHandler = {
      hover(event, uri, range) {
        const target = terminalOscTarget(uri);
        hoveredLink = undefined;
        if (target) hoverHint(event, target, range.start.y - 1, undefined, range.start.x - 1);
      },
      leave: urlPointer.leave,
      allowNonHttpProtocols: true,
      activate(event, text, range) {
        const target = terminalOscTarget(text);
        if (target) activateLink(event, target, range.start.y - 1, range.start.x - 1);
      },
    };
    terminal.loadAddon(terminalHttpLinks((event, url) => {
      const target = terminalOscTarget(url);
      if (target) activateLink(event, target);
    }, urlPointer));
    const outputLinks = terminalOutputLinks(terminal, activateLink, {
      hover: hoverHint, leave: urlPointer.leave,
    });
    const hintScroll = terminal.onScroll(dismissHint);
    let cursor = 0;
    const outputPosition = new TerminalStreamPosition();
    let stopped = false;
    let exited = false;
    let replaying = false;
    let clearingScrollback = false;
    const scrollback = createTerminalScrollback(terminal, () => {
      if (stopped) return;
      terminal.clearSelection();
      search.clearDecorations();
      clearTerminalScrollback(terminal, conpty);
      terminal.scrollToBottom();
    });
    const clipboardReports = terminal.parser.registerOscHandler(52, createTerminalOscClipboard({
      enabled: () => !stopped && tuiClipboardRef.current,
      replaying: () => replaying,
      write: (text) => clipboard.writeText(text),
      blocked: () => {
        const text = localeRef.current.startsWith("zh")
          ? "终端程序无法写入剪贴板。可在终端设置中启用此功能。"
          : "The terminal app cannot write to your clipboard. Enable this in Terminal settings.";
        void api.toast.show({ text, level: "info" }).catch(() => {});
      },
      failed: () => {
        if (stopped) return;
        const text = localeRef.current.startsWith("zh")
          ? "终端程序无法复制文字。可选中文字后手动复制。"
          : "The terminal app could not copy text. Select it and copy manually.";
        void api.toast.show({ text, level: "error" }).catch(() => {});
      },
    }));
    const showFind = () => {
      dismissHint();
      const selection = terminal.getSelection();
      setFind((current) =>
        current?.addon === search
          ? { ...current, focusRequest: current.focusRequest + 1 }
          : {
              addon: search,
              initialQuery: /[\r\n]/.test(selection) ? "" : selection.slice(0, 512),
              focusRequest: 0,
            },
      );
    };
    const available = () => !stopped && activeRef.current;
    const selectionText = (selection: string) =>
      trimSelectionRef.current ? trimTerminalSelection(selection) : selection;
    const readQuickCommands = () => {
      if (!id || !available()) return Promise.reject(new Error("Terminal unavailable"));
      return commands.execute<QuickCommandList>("yomni.terminal.quick-commands.list", { tabId: id });
    };
    let restarting = false;
    const contextMenu = createTerminalContextMenu(terminal, api, clipboard, {
      available,
      selectionText,
      terminalReference: () => shellControls && id ? terminalReference(id) : undefined,
      locale: () => localeRef.current,
      canPaste: () => available() && !!id && !exited,
      paste: paste.paste,
      find: showFind,
      canSplit: () => shellControls && available() && !!id && !exited,
      split: (axis) => {
        const cwd = directories.at();
        return commands.execute("yomni.terminal.split", { tabId: id, axis, ...(cwd ? { cwd } : {}) });
      },
      canRestart: () => available() && !!id && exited && !restarting && restartableRef.current,
      retained: () => shellControls && api.workspace && available() && !!id && !exited && !restarting
        ? retainedRef.current : undefined,
      async retain(enabled) {
        const result = await commands.execute<{ retained: boolean }>("yomni.terminal.retain", { tabId: id, enabled });
        if (result.retained !== enabled) throw new Error("Terminal retention unavailable");
        if (!stopped) {
          retainedRef.current = result.retained;
          api.workspace?.saveState({ version: 1, data: null, ...(result.retained ? { reconnect: true } : {}) });
        }
      },
      async restart() {
        restarting = true;
        try {
          await commands.execute("yomni.terminal.restart", { tabId: id });
          if (!stopped) setRetry((value) => value + 1);
        } finally {
          restarting = false;
        }
      },
      canClear: () => shellControls && available() && !!id && !clearingScrollback,
      clear: () => void clearScrollback(),
      quickCommands: {
        load: async () => shellControls && id ? readQuickCommands() : undefined,
        manage: (initial) => setQuickCommandsDialog({
          initial,
          change: (input) => {
            if (!available()) return Promise.reject(new Error("Terminal unavailable"));
            return commands.execute<QuickCommandList>("yomni.terminal.quick-commands.change", { ...input, tabId: id });
          },
          reload: readQuickCommands,
        }),
        canRun: () => available() && !!id && !exited,
        run: (command) => terminal.input(quickCommandInput(command, shell)),
        runInNew: ({ id: commandId, revision }) => commands.execute(
          "yomni.terminal.quick-commands.run-new",
          { id: commandId, revision, tabId: id },
        ),
      },
      beforeOpen() {
        dismissHint();
        links.dismiss();
      },
    });
    contextMenuRef.current = contextMenu;
    const rightClickPastes = (event: MouseEvent) =>
      available() && rightClickPasteRef.current && !event.defaultPrevented &&
      event.button === 2 && !event.ctrlKey && !event.shiftKey &&
      terminal.modes.mouseTrackingMode === "none";
    let selectingWithMouse = false;
    let middlePress: { link: NonNullable<typeof hoveredLink>; x: number; y: number } | undefined;
    const captureMouseDown = (event: MouseEvent) => {
      dismissHint();
      linkMouse.blur();
      middlePress = undefined;
      const inScreen = event.target instanceof Element && !!event.target.closest(".xterm-screen");
      if (event.button === 1 && inScreen && available() && id && hoveredLink?.target.kind === "web" && middleLinkClickRef.current !== "none" &&
        !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && !terminal.hasSelection()) {
        middlePress = { link: hoveredLink, x: event.clientX, y: event.clientY };
        // Claim the button before xterm forwards a press to a mouse-aware TUI.
        event.preventDefault();
        event.stopPropagation();
        terminal.focus();
        return;
      }
      if (inScreen && available() && id && hoveredLink && hoveredLink.current?.() !== false &&
        terminal.modes.mouseTrackingMode !== "none" && !terminal.hasSelection() &&
        terminalPrimaryLinkClick(event, linkClickRef.current)) linkMouse.begin(event);
      if (rightClickPastes(event) && terminal.hasSelection()) event.stopPropagation();
      if (event.button === 0) {
        selectingWithMouse = available() && copyOnSelectRef.current && !event.altKey &&
          (terminal.modes.mouseTrackingMode === "none" || event.shiftKey) &&
          inScreen;
      }
    };
    const activateMiddleClick = (event: MouseEvent) => {
      if (event.button !== 1 || !middlePress) return;
      const press = middlePress;
      middlePress = undefined;
      event.preventDefault();
      event.stopPropagation();
      if (press.link === hoveredLink && press.link.current?.() !== false &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 6)
        void links.activate(event, press.link.target);
    };
    const copyMouseSelection = (event: MouseEvent) => {
      if (event.button !== 0 || !selectingWithMouse) return;
      selectingWithMouse = false;
      if (!available() || !copyOnSelectRef.current) return;
      const selection = terminal.getSelection();
      if (selection) void contextMenu.copySelection(selection);
    };
    const openContext = (event: MouseEvent) => {
      if (!available() || event.defaultPrevented) return;
      if (terminal.modes.mouseTrackingMode !== "none" && !event.shiftKey) return;
      const quickPaste = rightClickPastes(event);
      if (!quickPaste && !api.menu) return;
      event.preventDefault();
      event.stopPropagation();
      if (quickPaste) void contextMenu.copyOrPaste().catch(() => {});
      else void contextMenu.show(event.clientX, event.clientY).catch(() => {});
    };
    host.addEventListener("mousedown", captureMouseDown, true);
    host.addEventListener("auxclick", activateMiddleClick, true);
    window.addEventListener("mousemove", linkMouse.move, true);
    window.addEventListener("mouseup", linkMouse.release, true);
    window.addEventListener("blur", linkMouse.blur);
    window.addEventListener("mouseup", copyMouseSelection);
    host.addEventListener("contextmenu", openContext, true);
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type === "keydown" && event.key === "Escape") dismissHint();
      if (event.type === "keydown" && terminalFindShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        showFind();
        return false;
      }
      if (event.type === "keydown" && !event.isComposing && event.keyCode !== 229) {
        if (api.menu && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
          event.preventDefault();
          event.stopPropagation();
          const bounds = host.getBoundingClientRect();
          void contextMenu.show(bounds.left + 12, bounds.top + 12, true).catch(() => {});
          return false;
        }
        const mac = navigator.platform.startsWith("Mac");
        const copy = mac ? event.metaKey : event.ctrlKey && event.shiftKey;
        if (copy && !event.altKey && event.key.toLowerCase() === "c" && terminal.hasSelection()) {
          event.preventDefault();
          event.stopPropagation();
          void contextMenu.copySelection(terminal.getSelection());
          return false;
        }
      }
      if (shiftEnter) {
        if (
          !id ||
          exited ||
          event.key !== "Enter" ||
          !event.shiftKey ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.isComposing ||
          event.keyCode === 229 ||
          event.type === "keyup"
        ) {
          return true;
        }
        event.preventDefault();
        if (event.type === "keydown")
          terminal.input(shiftEnterInput(shiftEnter));
        return false;
      }
      return true;
    });
    const clipboardCopy = (event: ClipboardEvent) => {
      if (!available() || event.defaultPrevented || !event.clipboardData ||
        !trimSelectionRef.current || !terminal.hasSelection()) return;
      const selection = terminal.getSelection();
      const text = selectionText(selection);
      if (text === selection) return;
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    host.addEventListener("copy", clipboardCopy, true);
    const clipboardPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain");
      if (!text || event.defaultPrevented || !id || exited) return;
      event.preventDefault();
      event.stopPropagation();
      paste.paste(text);
    };
    host.addEventListener("paste", clipboardPaste, true);
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    let sizeRevision = 0;
    let sentRevision = 0;
    let resizingPty = false;
    let desiredSize: { cols: number; rows: number } | undefined;
    // xterm can receive keystrokes as soon as it has focus. The stream ID
    // and the first PTY resize travel over separate asynchronous channels.
    // Keep those keys local to this mount until both have settled.
    let firstKeys: string[] | undefined = [];
    const writeInput = (data: string) => {
      if (stopped || exited || startupError) return;
      if (firstKeys) {
        firstKeys.push(data);
        return;
      }
      if (id)
        void (stream.write ? stream.write(id, data) :
          commands.execute("yomni.terminal.input", { tabId: id, data }))
          .catch(() => {
            if (!stopped && !exited && activeRef.current)
              setError(localeRef.current.startsWith("zh")
                ? "输入未送达终端。请检查终端状态后重试。"
                : "Input did not reach the terminal. Check its status and retry.");
          });
    };
    const releaseInput = () => {
      if (!firstKeys) return;
      const keys = firstKeys;
      firstKeys = undefined;
      for (const data of keys) writeInput(data);
    };
    const flushPtySize = () => {
      const host = element.current;
      if (
        stopped ||
        exited ||
        !activeRef.current ||
        !id ||
        !host ||
        resizingPty ||
        resizeTimer ||
        !desiredSize ||
        !usableTerminalLayout(host.clientWidth, host.clientHeight, desiredSize)
      )
        return;
      const { cols, rows } = desiredSize;
      const revision = sizeRevision;
      if (revision === sentRevision) return;
      resizingPty = true;
      let succeeded = false;
      void commands
        .execute("yomni.terminal.resize", { tabId: id, cols, rows })
        .then(() => {
          sentRevision = revision;
          succeeded = true;
        })
        .catch(() => {
          if (!stopped && !exited && activeRef.current && revision === sizeRevision)
            setError(localeRef.current.startsWith("zh")
              ? "终端尺寸未同步，请重试。"
              : "Could not resize the terminal. Try again.");
        })
        .finally(() => {
          resizingPty = false;
          releaseInput();
          // A newer size is eligible only after its own quiet period ends.
          if (succeeded) flushPtySize();
        });
    };
    const resizePty = () => {
      // A conversation transcript wraps in xterm and has no operating-system PTY to resize.
      if (!shellControls || replaying || !activeRef.current) return;
      const host = element.current;
      if (
        stopped ||
        exited ||
        !id ||
        !host ||
        !usableTerminalLayout(host.clientWidth, host.clientHeight, terminal)
      )
        return;
      if (
        desiredSize?.cols === terminal.cols &&
        desiredSize.rows === terminal.rows
      )
        return;
      desiredSize = { cols: terminal.cols, rows: terminal.rows };
      sizeRevision++;
      // The first prompt and keyboard input need the real grid immediately.
      if (sizeRevision === 1) return flushPtySize();
      if (resizeTimer) clearTimeout(resizeTimer);
      // ConPTY can repaint the entire screen on resize. Like Snow, update the
      // local terminal immediately but notify the shell only after dragging settles.
      resizeTimer = setTimeout(() => {
        resizeTimer = undefined;
        flushPtySize();
      }, 120);
    };
    const fitVisible = () => {
      if (replaying || !activeRef.current) return;
      const host = element.current;
      const dimensions = fit.proposeDimensions();
      if (
        !host ||
        !usableTerminalLayout(
          host.clientWidth,
          host.clientHeight,
          dimensions,
        ) ||
        !dimensions
      )
        return;
      if (
        terminal.cols !== dimensions.cols ||
        terminal.rows !== dimensions.rows
      ) {
        prepareTerminalReflow(terminal, dimensions.cols);
        // Keep FitAddon's renderer invalidation, as Snow does. A bare resize
        // is not a replacement for its complete fit path.
        fit.fit();
      }
      // Also synchronize when xterm's default size already equals the measured size.
      resizePty();
    };
    fitOnActivation.current = () => {
      fitVisible();
      flushPtySize();
    };
    fitVisible();
    const buffered: TerminalOutputEvent[] = [];
    let pendingExit: TerminalExitEvent | undefined;
    let parsedCursor = 0;
    let ackTimer: ReturnType<typeof setTimeout> | undefined;
    const parsed = (offset: number) => {
      if (offset > 0) monitor?.parsed();
      if (stopped || !stream.acknowledge) return;
      parsedCursor = Math.max(parsedCursor, offset);
      ackTimer ??= setTimeout(() => {
        ackTimer = undefined;
        if (!stopped) void stream.acknowledge?.(id, parsedCursor).catch(() => {});
      }, 8);
    };
    const apply = (event: TerminalOutputEvent) => {
      if (stopped) return;
      if (!id || clearingScrollback) {
        buffered.push(event);
        return;
      }
      if (event.id !== id) return;
      if (event.data) monitor?.output();
      if (event.replayCursor !== undefined) {
        cursor = event.replayCursor;
        outputPosition.anchor(id, cursor);
        // In-band reset runs after any writes already queued in xterm.
        terminal.write("\x18\x1bc", () => {
          directories.clear();
          replaying = true;
        });
        scrollback.replay();
        scrollback.write(event.data, cursor, () => {
          replaying = false;
          parsed(event.replayCursor!);
        });
        return;
      }
      const offset = event.offset ?? cursor;
      const skip = Math.max(0, cursor - offset);
      if (skip < event.data.length) {
        const data = event.data.slice(skip);
        const delivery = streamDeliveryOf(
          data,
          {
            data: event.data,
            seq: event.offset === undefined ? undefined : offset + event.data.length,
            midEscape: event.midEscape,
          },
          { seqCountsChars: true },
        );
        const admitted = outputPosition.admit(id, data, delivery);
        if (admitted !== null) {
          paste.output(admitted);
          scrollback.write(admitted, offset + event.data.length, () => parsed(offset + event.data.length));
        } else scrollback.write("", offset + event.data.length, () => parsed(offset + event.data.length));
      }
      cursor = Math.max(cursor, offset + event.data.length);
    };
    const exit = (event: TerminalExitEvent) => {
      if (stopped) return;
      if (!id || clearingScrollback) {
        pendingExit = event;
        return;
      }
      if (event.id !== id || exited) return;
      exited = true;
      monitor?.dispose();
      if (retainedRef.current) {
        retainedRef.current = false;
        api.workspace?.saveState({ version: 1, data: null });
      }
      outputPosition.reset(id);
      terminal.writeln(`\r\n[process exited with code ${event.exitCode}]`);
    };
    const drainOutput = () => {
      for (const event of buffered.splice(0)) apply(event);
      if (pendingExit) {
        const event = pendingExit;
        pendingExit = undefined;
        exit(event);
      }
    };
    async function clearScrollback() {
      const clearThrough = cursor;
      clearingScrollback = true;
      try {
        const result = await commands.execute<{ clearOffsets: number[] }>("yomni.terminal.scrollback", {
          tabId: id, clearThrough,
        });
        if (stopped) return;
        setFind((current) => current?.addon === search ? null : current);
        scrollback.remember(result.clearOffsets);
        scrollback.write("", clearThrough, () => {});
      } catch {
        if (stopped) return;
        const text = localeRef.current.startsWith("zh")
          ? "无法清除终端历史。请重试。"
          : "Could not clear the terminal scrollback. Try again.";
        void api.toast.show({ text, level: "error" }).catch(() => {});
      } finally {
        clearingScrollback = false;
        if (!stopped) drainOutput();
      }
    }
    const stopOutput = stream.onOutput(apply);
    const stopExit = stream.onExit(exit);
    // Subscribe before replay to avoid losing output while attach is resolving.
    void (
      startupError ? Promise.reject(new Error(startupError)) : stream.attach(stream.acknowledge ? { flowControl: true } : undefined)
    )
      .then(async (info) => {
        if (stopped) return;
        const state = shellControls ? await commands.execute<{ clearOffsets: number[] }>("yomni.terminal.scrollback", {
          tabId: info.id,
        }).catch(() => undefined) : undefined;
        if (stopped) return;
        id = info.id;
        monitor?.attached(!!info.raw || !!info.frame?.data);
        shell = info.shell ?? "";
        attachmentDirectory = info.cwd;
        scrollback.remember(state?.clearOffsets ?? []);
        replaying = true;
        const finishReplay = () => {
          replaying = false;
          if (stopped) return;
          parsed(info.nextCursor);
          if (info.alive) fitVisible();
        };
        const frame = info.frame;
        if (frame && frame.cursor >= info.baseOffset && frame.cursor <= info.nextCursor) {
          // Parse the serialized cells at their original width before fitting
          // to the restored panel. The raw tail is newer than the frame.
          const tail = info.raw.slice(info.raw.length - (info.nextCursor - frame.cursor));
          writeReplayFrame(terminal, scrollback.write, frame, tail, finishReplay);
        } else if (info.raw) {
          if (info.size) terminal.resize(info.size.cols, info.size.rows);
          scrollback.write(info.raw, info.nextCursor, finishReplay);
        } else {
          replaying = false;
          parsed(info.nextCursor);
        }
        cursor = info.nextCursor;
        outputPosition.anchor(id, cursor);
        drainOutput();
        if (!info.alive) exit({ id, exitCode: info.exitCode ?? -1 });
        if (info.alive) fitVisible();
        if (!shellControls) releaseInput();
      })
      .catch(() => {
        monitor?.dispose();
        if (!stopped) {
          firstKeys = undefined;
          buffered.length = 0;
          setError(startupError ?? (localeRef.current.startsWith("zh")
            ? "无法连接终端。请重试，或重新打开对话。"
            : "Could not connect to the terminal. Retry or reopen the conversation."));
        }
      });
    let motionFrame = 0;
    let pendingMotion: string | undefined;
    const flushMotion = () => {
      cancelAnimationFrame(motionFrame);
      motionFrame = 0;
      const motion = pendingMotion;
      pendingMotion = undefined;
      if (!motion) return;
      if (!firstKeys && id && !exited && stream.writeMotion) stream.writeMotion(id, motion);
      else writeInput(motion);
    };
    const forwardInput = (data: string) => {
      // SGR mouse motion is replaceable until a key, click or release arrives.
      const mouse = /^\x1b\[<(\d+);\d+;\d+M$/.exec(data);
      if (mouse && (Number(mouse[1]) & 32)) {
        pendingMotion = data;
        motionFrame ||= requestAnimationFrame(flushMotion);
        return;
      }
      if (motionFrame) flushMotion();
      paste.input(data);
      writeInput(data);
    };
    const input = bindTerminalInput(terminal, () => replaying, (data) => linkMouse.input(data, forwardInput));
    const observer = new ResizeObserver(() => {
      if (
        !element.current ||
        element.current.clientWidth === 0 ||
        element.current.clientHeight === 0
      )
        return;
      try {
        // ResizeObserver runs before paint. A second animation-frame hop would
        // expose a frame with the old terminal geometry inside the resized panel.
        fitVisible();
      } catch {
        // Ignore transient layout states while the panel is moving.
      }
    });
    const terminalResize = terminal.onResize(resizePty);
    observer.observe(host);
    terminal.focus();
    return () => {
      stopped = true;
      stopOutput();
      stopExit();
      setFind((current) => current?.addon === search ? null : current);
      links.dismiss();
      linkActionsRef.current = null;
      dismissHint();
      hintScroll.dispose();
      linkHintControls.current = null;
      contextMenu.dismiss();
      contextMenuRef.current = null;
      outputLinks.dispose();
      directories.dispose();
      clipboardReports.dispose();
      unbindComposition?.();
      host.removeEventListener("copy", clipboardCopy, true);
      host.removeEventListener("paste", clipboardPaste, true);
      host.removeEventListener("mousedown", captureMouseDown, true);
      host.removeEventListener("auxclick", activateMiddleClick, true);
      window.removeEventListener("mousemove", linkMouse.move, true);
      window.removeEventListener("mouseup", linkMouse.release, true);
      window.removeEventListener("blur", linkMouse.blur);
      linkMouse.dispose();
      window.removeEventListener("mouseup", copyMouseSelection);
      host.removeEventListener("contextmenu", openContext, true);
      // Surface disposal closes the PTY; navigation and renderer cleanup do not.
      observer.disconnect();
      cancelAnimationFrame(motionFrame);
      clearTimeout(ackTimer);
      if (monitor) {
        document.removeEventListener("visibilitychange", observeVisibility);
        monitor.dispose();
        startupRef.current = undefined;
      }
      if (resizeTimer) clearTimeout(resizeTimer);
      terminalResize.dispose();
      fitOnActivation.current = undefined;
      input.dispose();
      terminal.dispose();
      if (terminalRef.current === terminal) terminalRef.current = null;
    };
  }, [api, clipboard, shellControls, startupError, shiftEnter, windowsInputRecords, conpty, reflowPrompt, retry, agentLaunch]);
  useEffect(() => {
    startupRef.current?.active(active && !document.hidden);
    if (active) {
      const frame = requestAnimationFrame(() => fitOnActivation.current?.());
      return () => cancelAnimationFrame(frame);
    }
    linkHintControls.current?.close();
    linkActionsRef.current?.dismiss();
    contextMenuRef.current?.dismiss();
    setQuickCommandsDialog(null);
  }, [active]);
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal || !active || !gpuRendering) return;
    let renderer: WebglAddon | undefined;
    let contextLost = false;
    const update = () => {
      if (document.hidden || contextLost) {
        renderer?.dispose();
        renderer = undefined;
        return;
      }
      if (renderer) return;
      try {
        const addon = new WebglAddon();
        terminal.loadAddon(addon);
        renderer = addon;
        addon.onContextLoss(() => {
          contextLost = true;
          update();
        });
      } catch {
        contextLost = true;
      }
    };
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      document.removeEventListener("visibilitychange", update);
      renderer?.dispose();
    };
  }, [active, gpuRendering, api, startupError, shiftEnter, windowsInputRecords, retry]);
  useEffect(() => {
    if (terminalRef.current)
      terminalRef.current.options.theme = terminalTheme(snapshot.theme);
  }, [snapshot.theme]);
  useEffect(() => {
    if (error)
      terminalRef.current?.writeln(
        `\r\n\x1b[31m${operationErrorDetail(error).replace(/\n/g, "\r\n")}\x1b[0m`,
      );
  }, [error]);
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options = {
      fontFamily: String(
        values.fontFamily ?? "Cascadia Mono, Consolas, monospace",
      ),
      fontSize: Number(values.fontSize ?? 13),
      lineHeight: Number(values.lineHeight ?? 1.2),
      scrollback: Number(values.scrollback ?? 5000),
      screenReaderMode: values.screenReaderMode === true,
      scrollOnUserInput: values.scrollOnUserInput !== false,
    };
  }, [
    values.fontFamily,
    values.fontSize,
    values.lineHeight,
    values.scrollback,
    values.screenReaderMode,
    values.scrollOnUserInput,
  ]);
  const { theme, locale } = snapshot;
  const colors = theme?.colors;
  const palette = Object.fromEntries(
    (["page", "card", "control", "ink", "muted", "line", "soft"] as const)
      .filter((key) => colors?.[key])
      .map((key) => [`--yomni-${key}`, colors![key]]),
  );
  if (theme?.accent) palette["--yomni-accent"] = theme.accent;
  const variables = Object.entries(palette).map(([key, value]) => `${key}:${value};`).join("");
  return (
    <>
      <style>
        {uiCss + menuCss + xtermCss + css.replace(/html,\s*body,\s*#root,/g, ":host,") +
          `:host{color-scheme:${theme?.mode ?? "light"};${variables}}`}
      </style>
      <UiProvider
        density="compact"
        portalContainer={overlayRoot}
        theme={theme?.mode}
        locale={locale.startsWith("zh") ? "zh-CN" : "en"}
        style={{ height: "100%", ...palette } as React.CSSProperties}
      >
        <main className="terminal-shell">
          {startupError && startup?.newLaunchRequired
            ? <p role="status" className="terminal-notice">{startupError}</p>
            : <div ref={element} className="terminal-host" />}
          {active && linkHint && linkHintControls.current && (
            <TerminalLinkHint
              data={linkHint}
              locale={locale}
              clickBehavior={terminalLinkClickBehavior(values.linkClickBehavior)}
              browserPreference={browserPreference}
              {...linkHintControls.current}
            />
          )}
          {find && (
            <TerminalFind
              {...find}
              locale={locale}
              theme={theme}
              close={() => {
                setFind(null);
                terminalRef.current?.focus();
              }}
            />
          )}
          {active && quickCommandsDialog && (
            <TerminalQuickCommandsDialog
              {...quickCommandsDialog}
              locale={locale}
              close={() => setQuickCommandsDialog(null)}
            />
          )}
          {error && !startup?.newLaunchRequired && (
            <Button
              className="terminal-retry"
              onClick={() => setRetry((value) => value + 1)}
            >
              {locale.startsWith("zh") ? "重试" : "Retry"}
            </Button>
          )}
        </main>
      </UiProvider>
    </>
  );
}
