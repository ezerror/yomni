import type { TerminalReplayFrame } from "@yomni/contracts";
import type { Terminal } from "@xterm/headless";
import {
  closeLink,
  hyperlink,
  linkData,
  paintGrid,
  wideOverwrite,
  style,
  type Pen,
  type LinkSource,
} from "./pty-grid";

// Optional xterm 6 internals expose the pen and saved registers.
// Fall back to the recorded cursor and margins when absent.
type Tabs = Record<number, boolean | undefined>;
type Charset = Record<string, string> | undefined;

interface XtermState extends LinkSource {
  _charsetService?: {
    charset: Charset;
    _charsets?: Charset[];
    glevel: number;
  };
  _inputHandler?: { _curAttrData?: Pen };
  _bufferService?: {
    buffer?: {
      savedY: number;
      savedX: number;
      savedCurAttrData: Pen;
      savedCharset?: Charset;
      tabs?: Tabs;
      scrollTop: number;
      scrollBottom: number;
    };
    buffers?: {
      normal?: { savedCurAttrData: Pen; tabs?: Tabs; savedCharset?: Charset };
    };
  };
}

const csi = "\x1b[";
// xterm does not expose tab stops or the DEC graphics registers in modes.
// Recreate only non-default stops, before restoring margins and the cursor.
function tabStops(term: Terminal, tabs?: Tabs) {
  if (!tabs) return "";
  const width = term.options.tabStopWidth ?? 8;
  let result = "";
  let changed = false;
  for (let col = 0; col < term.cols; col++) {
    if (!!tabs[col] !== (col % width === 0)) changed = true;
    if (tabs[col]) result += csi + (col + 1) + "G\x1bH";
  }
  return changed ? csi + "3g" + result : "";
}

function lineDrawing(set: Charset) {
  return set?.q === "\u2500" && set.x === "\u2502";
}

function characterSets(service: XtermState["_charsetService"]) {
  if (!service) return "";
  let result = "";
  for (let slot = 0; slot < 4; slot++) {
    const set =
      slot === service.glevel ? service.charset : service._charsets?.[slot];
    if (lineDrawing(set)) result += "\x1b" + "()*+"[slot] + "0";
  }
  return result + (["", "\x0e", "\x1bn", "\x1bo"][service.glevel] ?? "");
}

// Full-width characters clipped at the right edge cannot be typed back
// with VT without wrapping. Retain only the missing cells and never resize
// the live PTY or reflow the shell to reconstruct them.
function alternateTails(term: Terminal, budget: number) {
  const buffer = term.buffer.active;
  if (buffer.type !== "alternate" || budget <= 0) return;
  const core = (term as unknown as { _core?: XtermState })._core;
  type Row = NonNullable<TerminalReplayFrame["alternateTails"]>[number];
  const tails: Row[] = [];
  const pen = buffer.getNullCell() as Pen;
  let remaining = budget - 24;
  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line || line.length <= term.cols) continue;
    const cells: Row["cells"][number][] = [];
    const clipped = line.getCell(term.cols - 1)?.getWidth() === 2;
    for (let x = term.cols - Number(clipped); x < line.length; x++) {
      if (!line.getCell(x, pen)) continue;
      if (pen.fg === undefined || pen.bg === undefined) return;
      const text = pen.getChars(),
        width = pen.getWidth();
      if (!text && width === 1 && pen.isAttributeDefault()) continue;
      const basic = [x, width, text, pen.fg, pen.bg] as const;
      const link = linkData(core, pen);
      const ext = pen.hasExtendedAttrs?.() ? pen.extended?.ext : undefined;
      const cell = link
        ? ([...basic, ext ?? 0, link] as const)
        : ext !== undefined
          ? ([...basic, ext] as const)
          : basic;
      remaining -= JSON.stringify(cell).length + 1;
      if (remaining < 0) return;
      cells.push(cell);
    }
    // Even an empty suffix matters. In insert mode xterm shifts the
    // visible text into these cells before the next resize.
    remaining -= 48;
    if (remaining < 0) return;
    tails.push({ row, length: line.length, cells });
  }
  return tails.length ? tails : undefined;
}

export function snapshotBuffers(
  term: Terminal,
  scrollback: boolean,
  budget: number,
) {
  const core = (term as unknown as { _core?: XtermState })._core;
  const shell = term.buffer.normal;
  const normalBlanks: number[] = [];
  const frame = (data: string) => {
    let remaining = budget - data.length;
    // Bound optional metadata together with the original VT frame.
    const keepBlanks =
      normalBlanks.length > 0 && normalBlanks.length * 9 + 24 <= remaining;
    if (keepBlanks) remaining -= normalBlanks.length * 9 + 24;
    const tails = alternateTails(term, remaining);
    return {
      data,
      ...(keepBlanks && { normalBlanks }),
      ...(tails && { alternateTails: tails }),
    };
  };
  const body = paintGrid(
    shell,
    term.cols,
    scrollback ? 0 : shell.baseY,
    core,
    budget,
    normalBlanks,
  );
  if (body === undefined) return;
  if (term.buffer.active.type !== "alternate") return frame(body);

  // The original shell cursor and pen must be saved before drawing the TUI.
  const normal = core?._bufferService?.buffers?.normal;
  const saved = normal?.savedCurAttrData;
  const link = hyperlink(core, saved);
  const graphics = lineDrawing(normal?.savedCharset);
  const enter =
    tabStops(term, normal?.tabs) +
    csi +
    (shell.cursorY + 1) +
    ";" +
    (shell.cursorX + 1) +
    "H" +
    style(saved) +
    link +
    (graphics ? "\x1b(0" : "") +
    csi +
    "?1049h" +
    (graphics ? "\x1b(B" : "") +
    (link ? closeLink : "") +
    style() +
    csi +
    "H";
  const alt = paintGrid(
    term.buffer.active,
    term.cols,
    0,
    core,
    budget - body.length - enter.length,
  );
  return alt === undefined ? undefined : frame(body + enter + alt);
}

function inputModes(term: Terminal) {
  const modes = term.modes;
  const tracking = { none: 0, x10: 9, vt200: 1000, drag: 1002, any: 1003 };
  const enabled = [
    modes.applicationCursorKeysMode && 1,
    modes.applicationKeypadMode && 66,
    modes.bracketedPasteMode && 2004,
    modes.reverseWraparoundMode && 45,
    modes.sendFocusMode && 1004,
    tracking[modes.mouseTrackingMode],
  ].filter(Boolean);
  // Synchronized output is transient and may never be ended on a fresh view.
  return (
    (enabled.length ? csi + "?" + enabled.join(";") + "h" : "") +
    (modes.wraparoundMode ? "" : csi + "?7l")
  );
}

export function snapshotCursor(
  term: Terminal,
  saved?: [number, number],
  margins?: [number, number],
) {
  const core = (term as unknown as { _core?: XtermState })._core;
  const source = core?._bufferService?.buffer;
  const pen = core?._inputHandler?._curAttrData;
  const buffer = term.buffer.active;
  const modes = term.modes;
  const region = source
    ? ([source.scrollTop + 1, source.scrollBottom + 1] as const)
    : margins;
  const cup = (row: number, col: number) =>
    csi + Math.max(1, row) + ";" + Math.max(1, col) + "H";
  let result = "";
  result += tabStops(term, source?.tabs);
  if (region && (region[0] > 1 || region[1] < term.rows))
    result += csi + region.join(";") + "r";
  // Reflow can move even the default saved register. ESC 8 then restores
  // that rebased position without an earlier explicit save in our replay.
  const register: [number, number] | undefined = source
    ? [source.savedY - buffer.baseY + 1, source.savedX + 1]
    : saved;
  if (register && (saved || register[0] > 1 || register[1] > 1)) {
    const [row, column] = register;
    const graphics = lineDrawing(source?.savedCharset);
    result += cup(row, column) + style(source?.savedCurAttrData);
    result += graphics ? "\x1b(0\x1b7\x1b(B" : "\x1b7";
  }
  const liveStyle = style(pen);
  const liveLink = hyperlink(core, pen);
  if (modes.originMode) result += csi + "?6h";
  const offset = modes.originMode && region ? region[0] - 1 : 0;
  const row = buffer.cursorY + 1 - offset;
  if (buffer.cursorX < term.cols) {
    // DECRC restores flags but can leave an inactive underline register
    // which a later OSC 8 open/close reactivates. Restore it before CUP,
    // while the saved attributes are still the default.
    const underline = pen?.extended?.underlineStyle;
    if (
      underline &&
      !pen?.isUnderline() &&
      !pen?.extended?.urlId &&
      source?.savedCurAttrData.isAttributeDefault()
    ) {
      result +=
        csi +
        "4:" +
        underline +
        "m\x1b8" +
        style(pen, { reset: false }) +
        cup(row, buffer.cursorX + 1);
    } else result += cup(row, buffer.cursorX + 1) + liveStyle + liveLink;
  } else {
    // A CUP stops one cell short of pending wrap. Reprint the last complete
    // glyph, including its width and style, then restore the pen for new data.
    const line = buffer.getLine(buffer.baseY + buffer.cursorY);
    let x = term.cols - 1;
    if (line?.getCell(x)?.getWidth() === 0) x--;
    const edge = line?.getCell(x);
    if (
      edge &&
      row > 0 &&
      (!modes.originMode || !region || buffer.cursorY < region[1])
    ) {
      const previous = x === term.cols - 1 ? line?.getCell(x - 1) : undefined;
      if (previous?.getWidth() === 2) {
        result +=
          cup(row, x) +
          wideOverwrite(core, previous, edge, x - 1, term.cols) +
          liveStyle +
          liveLink;
      } else {
        const edgeStyle = style(edge);
        const edgeLink = hyperlink(core, edge);
        result +=
          cup(row, x + 1) + edgeStyle + edgeLink + (edge.getChars() || " ");
        if (!edge.getChars() && !line?.translateToString(true))
          result += csi + "1K";
        if (edgeStyle !== liveStyle) result += liveStyle;
        if (edgeLink !== liveLink)
          result += (edgeLink ? closeLink : "") + liveLink;
      }
    } else result += liveStyle + liveLink;
  }
  if (modes.insertMode) result += csi + "4h";
  if (term.options.convertEol) result += csi + "20h";
  // A resize can leave DECSC below the viewport. CUP would clamp it to
  // the last visible line and ESC 8 would jump too high after scrolling.
  const savedRow = register && register[0] - 1;
  return {
    data: result + inputModes(term) + characterSets(core?._charsetService),
    ...(savedRow !== undefined && savedRow >= term.rows
      ? { savedCursorRow: savedRow }
      : {}),
  };
}
