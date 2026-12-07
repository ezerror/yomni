import type { Terminal } from "@xterm/xterm";

type Selection = { prefix: string; suffix: string; original: string };
type Pending = {
  selection: Selection;
  preedit: string;
  end: string;
  inserted: boolean;
  keypresses: string;
};

function selection(textarea: HTMLTextAreaElement): Selection {
  return {
    prefix: textarea.value.slice(0, textarea.selectionStart),
    suffix: textarea.value.slice(textarea.selectionEnd),
    original: textarea.value,
  };
}

function replacement(value: string, { prefix, suffix }: Selection) {
  if (!value.startsWith(prefix) || !value.endsWith(suffix)) return undefined;
  const end = value.length - suffix.length;
  return end >= prefix.length ? value.slice(prefix.length, end) : undefined;
}

/** The composition, keypress and input events can report the same keystroke. */
export function bindTerminalComposition(terminal: Terminal) {
  const textarea = terminal.textarea;
  const helpers = textarea?.parentElement;
  const screen = terminal.element?.querySelector<HTMLElement>(".xterm-screen");
  const view = screen?.querySelector<HTMLElement>(".composition-view");
  if (!textarea || !helpers || !screen || !view) return;

  let active: Omit<Pending, "end" | "keypresses"> | undefined;
  let pending: Pending | undefined;
  let canceledKey: { code: string; timeStamp: number } | undefined;
  let processKey: Selection | undefined;
  let finalizer: ReturnType<typeof setTimeout> | undefined;
  let processTimer: ReturnType<typeof setTimeout> | undefined;

  const send = (text: string) => {
    if (text) terminal.input(text);
  };
  const position = () => {
    if (!active) return;
    const { cursorX, cursorY, baseY, viewportY } = terminal.buffer.active;
    const width = screen.clientWidth / terminal.cols;
    const height = screen.clientHeight / terminal.rows;
    const left = `${Math.min(cursorX, terminal.cols - 1) * width}px`;
    const row = cursorY + baseY - viewportY;
    const top = `${Math.max(0, Math.min(row, terminal.rows - 1)) * height}px`;
    Object.assign(view.style, {
      left,
      top,
      height: `${height}px`,
      lineHeight: `${height}px`,
      fontFamily: terminal.options.fontFamily,
      fontSize: `${terminal.options.fontSize}px`,
      color: terminal.options.theme?.foreground,
      backgroundColor: terminal.options.theme?.background,
    });
    Object.assign(textarea.style, {
      left,
      top,
      width: `${Math.max(view.offsetWidth, 1)}px`,
      height: `${Math.max(height, 1)}px`,
      lineHeight: `${height}px`,
    });
  };
  const endPreedit = () => {
    active = undefined;
    view.classList.remove("active");
    view.textContent = "";
    for (const property of ["left", "top", "width", "height", "line-height"])
      textarea.style.removeProperty(property);
  };
  const forgetProcessKey = () => {
    clearTimeout(processTimer);
    processKey = undefined;
  };
  const flush = (input?: string) => {
    clearTimeout(finalizer);
    const commit = pending;
    pending = undefined;
    if (!commit) return;
    const region = replacement(textarea.value, commit.selection);
    const candidate = commit.inserted
      ? (region ?? input ?? commit.end)
      : commit.end || (input ? "" : (region ?? ""));
    // The textarea may already contain a prefix of the queued keypresses.
    const keys = commit.keypresses;
    const tail =
      !commit.end && region?.startsWith(commit.preedit)
        ? region.slice(commit.preedit.length)
        : "";
    if (input) {
      send(candidate && candidate !== input ? candidate + input : input);
    } else if (tail && keys.startsWith(tail)) {
      send(commit.preedit + keys);
    } else {
      send(candidate + (keys === candidate ? "" : keys));
    }
  };
  const onStart = (event: CompositionEvent) => {
    event.stopPropagation();
    flush();
    forgetProcessKey();
    canceledKey = undefined;
    active = {
      selection: selection(textarea),
      preedit: event.data,
      inserted: false,
    };
    view.classList.add("active");
    view.textContent = event.data;
    position();
  };
  const onUpdate = (event: CompositionEvent) => {
    event.stopPropagation();
    if (!active) return;
    if (event.data) active.preedit = event.data;
    view.textContent = event.data;
    position();
  };
  const onEnd = (event: CompositionEvent) => {
    event.stopPropagation();
    if (!active) return;
    pending = { ...active, end: event.data, keypresses: "" };
    endPreedit();
    finalizer = setTimeout(flush, 0);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      canceledKey?.code === event.code &&
      canceledKey.timeStamp === event.timeStamp
    ) {
      canceledKey = undefined;
      event.stopPropagation();
      return;
    }
    const belongsToIme = event.isComposing || event.keyCode === 229;
    if (event.key === "Escape" && (active || (pending && belongsToIme))) {
      clearTimeout(finalizer);
      pending = undefined;
      endPreedit();
      canceledKey = { code: event.code, timeStamp: event.timeStamp };
      event.stopPropagation();
      return;
    }
    if (active || belongsToIme) {
      event.stopPropagation();
      if (!active && !pending && event.keyCode === 229) {
        forgetProcessKey();
        processKey = selection(textarea);
        processTimer = setTimeout(() => {
          if (!processKey || textarea.value === processKey.original) return;
          const previous = processKey;
          processKey = undefined;
          if (textarea.value.length < previous.original.length) {
            send("\x7f");
          } else {
            send(replacement(textarea.value, previous) ?? textarea.value);
          }
        }, 0);
      }
      return;
    }
    if (!["Shift", "Alt", "Control", "Meta", "CapsLock"].includes(event.key)) {
      forgetProcessKey();
      flush();
    }
  };
  const onKeyPress = (event: KeyboardEvent) => {
    if (active) {
      event.stopPropagation();
      return;
    }
    if (!pending || event.ctrlKey || event.metaKey || event.altKey) return;
    const text = event.charCode
      ? String.fromCharCode(event.charCode)
      : event.key;
    if (Array.from(text).length !== 1) return;
    event.stopPropagation();
    pending.keypresses += text;
  };
  const onInput = (event: Event) => {
    if (!(event instanceof InputEvent)) return;
    if (active) {
      event.stopPropagation();
      if (event.inputType === "insertText" && event.data)
        active.inserted = true;
      return;
    }
    const inserted =
      event.inputType === "insertText" ||
      event.inputType === "insertFromComposition";
    if (!inserted || !event.data) return;
    if (pending || processKey) {
      event.stopPropagation();
      forgetProcessKey();
      if (pending) flush(event.data);
      else send(event.data);
    }
  };
  const cursor = terminal.onCursorMove(position);
  const resize = terminal.onResize(position);
  // Intercept before xterm's own capture listeners on the textarea.
  const listeners = new AbortController();
  const listen = <K extends keyof HTMLElementEventMap>(
    type: K,
    handle: (event: HTMLElementEventMap[K]) => void,
  ) => {
    helpers.addEventListener(
      type,
      (event) => {
        if (event.target === textarea) handle(event);
      },
      { capture: true, signal: listeners.signal },
    );
  };
  listen("compositionstart", onStart);
  listen("compositionupdate", onUpdate);
  listen("compositionend", onEnd);
  listen("keydown", onKeyDown);
  listen("keypress", onKeyPress);
  listen("input", onInput);
  return () => {
    clearTimeout(finalizer);
    forgetProcessKey();
    endPreedit();
    cursor.dispose();
    resize.dispose();
    listeners.abort();
  };
}
