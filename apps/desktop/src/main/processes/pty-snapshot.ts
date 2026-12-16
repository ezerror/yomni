import type { IBufferCell, Terminal } from "@xterm/headless";

export const maxFrameChars = 1_000_000;

// The pinned SerializeAddon emits only relative final moves. A full row,
// margins and a saved cursor require an absolute final position. The public
// buffer exposes cells but not the current pen or saved register. Keep the
// optional xterm 6 internals in this module and fall back to the recorded CUP.
type Pen = IBufferCell & {
  extended?: { urlId?: number };
  hasExtendedAttrs?(): number;
};
type Tabs = Record<number, boolean | undefined>;
type Charset = Record<string, string> | undefined;

interface XtermState {
  _charsetService?: {
    charset: Charset;
    _charsets?: Charset[];
    glevel: number;
  };
  _inputHandler?: { _curAttrData?: Pen };
  _oscLinkService?: {
    getLinkData(id: number): { id?: string; uri: string } | undefined;
  };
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
const closeLink = "\x1b]8;;\x07";
// A reused IBufferCell keeps its previous extension object after a plain cell
// is loaded. The presence flag, not the object, decides whether it is valid.
function linkId(pen?: Pen) {
  return pen?.hasExtendedAttrs?.() ? pen.extended?.urlId : undefined;
}
function style(pen?: Pen) {
  const codes = [0];
  if (pen) {
    if (pen.isBold()) codes.push(1);
    if (pen.isDim()) codes.push(2);
    if (pen.isItalic()) codes.push(3);
    if (pen.isUnderline() && !linkId(pen)) codes.push(4);
    if (pen.isBlink()) codes.push(5);
    if (pen.isInverse()) codes.push(7);
    if (pen.isInvisible()) codes.push(8);
    if (pen.isStrikethrough()) codes.push(9);
    if (pen.isOverline()) codes.push(53);
    for (const fg of [true, false]) {
      const value = fg ? pen.getFgColor() : pen.getBgColor();
      if (fg ? pen.isFgRGB() : pen.isBgRGB())
        codes.push(
          fg ? 38 : 48,
          2,
          (value >>> 16) & 255,
          (value >>> 8) & 255,
          value & 255,
        );
      else if (fg ? pen.isFgPalette() : pen.isBgPalette())
        codes.push(fg ? 38 : 48, 5, value);
    }
  }
  return csi + codes.join(";") + "m";
}

function hyperlink(core: XtermState | undefined, pen?: Pen) {
  const id = linkId(pen);
  const link = id && core?._oscLinkService?.getLinkData(id);
  if (
    !link ||
    !link.uri ||
    link.uri.length > 8192 ||
    /[\x00-\x1f\x7f-\x9f]/.test(link.uri)
  )
    return "";
  const tag =
    link.id && /^[a-zA-Z0-9._-]{1,256}$/.test(link.id) ? "id=" + link.id : "";
  return "\x1b]8;" + tag + ";" + link.uri + "\x07";
}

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

export function snapshotBuffers(term: Terminal, serialized: string) {
  if (term.buffer.active.type !== "alternate") return serialized;
  const core = (term as unknown as { _core?: XtermState })._core;
  const normal = core?._bufferService?.buffers?.normal;
  const saved = normal?.savedCurAttrData;
  if (!saved) return serialized;
  // The serializer uses the active pen for both buffers. DECSET 1049 must
  // save the original shell pen before the alternate screen is repainted.
  const link = hyperlink(core, saved);
  const tabs = tabStops(term, normal.tabs);
  const shell = term.buffer.normal;
  const position = tabs
    ? csi + (shell.cursorY + 1) + ";" + (shell.cursorX + 1) + "H"
    : "";
  const graphics = lineDrawing(normal.savedCharset);
  const enter = csi + "?1049h";
  return serialized.replace(
    enter,
    () =>
      tabs +
      position +
      style(saved) +
      link +
      (graphics ? "\x1b(0" : "") +
      enter +
      (graphics ? "\x1b(B" : "") +
      (link ? closeLink : "") +
      style(),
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
  if (modes.originMode) result += csi + "?6l";
  if (modes.insertMode) result += csi + "4l";
  result += tabStops(term, source?.tabs);
  if (region && (region[0] > 1 || region[1] < term.rows))
    result += csi + region.join(";") + "r";
  if (saved) {
    const row = source ? source.savedY - buffer.baseY + 1 : saved[0];
    const column = source ? source.savedX + 1 : saved[1];
    const graphics = lineDrawing(source?.savedCharset);
    result += cup(row, column) + style(source?.savedCurAttrData);
    result += graphics ? "\x1b(0\x1b7\x1b(B" : "\x1b7";
  }
  // SGR 22 drops both bold and faint. The stock serializer drops a surviving
  // intensity on transitions between the two. It also omits OSC 8 links.
  // Only repaint the affected runs, leaving the surrounding wrap flags intact.
  const cell = buffer.getNullCell() as Pen;
  let previous = 0;
  let repair = false;
  for (let y = 0; y < term.rows; y++) {
    // A wrapped OSC 8 link can expand on every row. Stop constructing
    // an oversize correction and let the caller fall back to the raw tail.
    if (result.length > maxFrameChars)
      throw new RangeError("PTY frame too large");
    const line = buffer.getLine(buffer.baseY + y);
    if (!line) continue;
    let currentStyle = "";
    let currentLink = "";
    for (let x = 0; x < term.cols; x++) {
      if (!line.getCell(x, cell) || !cell.getWidth()) continue;
      const intensity = Number(!!cell.isBold()) + 2 * Number(!!cell.isDim());
      if (intensity !== previous) {
        repair = !!(previous & ~intensity) && !!intensity;
        previous = intensity;
      }
      const link = hyperlink(core, cell);
      if (link !== currentLink) {
        result += (currentLink ? closeLink : "") + link;
        currentLink = link;
      }
      const text = cell.getChars();
      if (!text || (!repair && !link)) {
        currentStyle = "";
        continue;
      }
      const next = style(cell);
      if (!currentStyle) result += cup(y + 1, x + 1);
      if (next !== currentStyle) result += next;
      currentStyle = next;
      result += text;
    }
    if (currentLink) result += closeLink;
  }
  const liveStyle = style(pen);
  const liveLink = hyperlink(core, pen);
  if (modes.originMode) result += csi + "?6h";
  const offset = modes.originMode && region ? region[0] - 1 : 0;
  const row = buffer.cursorY + 1 - offset;
  if (buffer.cursorX < term.cols) {
    result += cup(row, buffer.cursorX + 1) + liveStyle + liveLink;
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
      const edgeStyle = style(edge);
      const edgeLink = hyperlink(core, edge);
      result +=
        cup(row, x + 1) + edgeStyle + edgeLink + (edge.getChars() || " ");
      if (!edge.getChars() && !line?.translateToString(true))
        result += csi + "1K";
      if (edgeStyle !== liveStyle) result += liveStyle;
      if (edgeLink !== liveLink)
        result += (edgeLink ? closeLink : "") + liveLink;
    } else result += liveStyle + liveLink;
  }
  if (modes.insertMode) result += csi + "4h";
  if (term.options.convertEol) result += csi + "20h";
  return result + characterSets(core?._charsetService);
}
