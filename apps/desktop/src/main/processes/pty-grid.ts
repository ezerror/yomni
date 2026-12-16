import type { IBuffer, IBufferCell } from "@xterm/headless";

export const maxFrameChars = 1_000_000;
export type Pen = IBufferCell & {
  fg?: number;
  bg?: number;
  extended?: { urlId?: number; underlineStyle?: number; ext?: number };
  hasExtendedAttrs?(): number;
};
export interface LinkSource {
  _oscLinkService?: {
    getLinkData(id: number): { id?: string; uri: string } | undefined;
  };
}

const csi = "\x1b[";
export const closeLink = "\x1b]8;;\x07";
// A reused IBufferCell keeps its previous extension object after a plain cell
// is loaded. The presence flag, not the object, decides whether it is valid.
function linkId(pen?: Pen) {
  return pen?.hasExtendedAttrs?.() ? pen.extended?.urlId : undefined;
}
export function style(
  pen?: Pen,
  options?: { linked?: boolean; blank?: boolean; reset?: boolean },
) {
  if (pen?.isAttributeDefault() && options?.reset !== false) return "\x1b[0m";
  const linked = options?.linked ?? !!linkId(pen);
  const blank = options?.blank;
  const codes = options?.reset === false ? [] : [0];
  if (pen) {
    if (pen.isBold()) codes.push(1);
    if (pen.isDim()) codes.push(2);
    if (pen.isItalic()) codes.push(3);
    if (!blank && pen.isUnderline() && !linked) codes.push(4);
    if (pen.isBlink()) codes.push(5);
    if (pen.isInverse()) codes.push(7);
    if (pen.isInvisible()) codes.push(8);
    if (!blank && pen.isStrikethrough()) codes.push(9);
    if (!blank && pen.isOverline()) codes.push(53);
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
  return codes.length ? csi + codes.join(";") + "m" : "";
}

export function linkData(core: LinkSource | undefined, pen?: Pen) {
  const id = linkId(pen);
  const link = id && core?._oscLinkService?.getLinkData(id);
  if (
    !link ||
    !link.uri ||
    link.uri.length > 8192 ||
    /[\x00-\x1f\x7f-\x9f]/.test(link.uri)
  )
    return;
  return link.id && /^[a-zA-Z0-9._-]{1,256}$/.test(link.id)
    ? { uri: link.uri, id: link.id }
    : { uri: link.uri };
}

export function hyperlink(core: LinkSource | undefined, pen?: Pen) {
  const link = linkData(core, pen);
  if (!link) return "";
  const tag = link.id ? "id=" + link.id : "";
  return "\x1b]8;" + tag + ";" + link.uri + "\x07";
}

const normal = style();

// Keep one run, never a cache of arbitrary terminal colors. The xterm 6
// packed flags cover plain attributes. Extended attributes (e.g. links)
// and other cell implementations always use the public accessors.
function runStyle() {
  let fg: number | undefined;
  let bg: number | undefined;
  let empty = false;
  let value = normal;
  return (cell: Pen, linked: boolean, blank: boolean) => {
    if (cell.isAttributeDefault()) return normal;
    if (
      cell.fg === undefined ||
      cell.bg === undefined ||
      cell.hasExtendedAttrs?.() !== 0
    )
      return style(cell, { linked, blank });
    if (fg === cell.fg && bg === cell.bg && empty === blank) return value;
    fg = cell.fg;
    bg = cell.bg;
    empty = blank;
    value = style(cell, { linked, blank });
    return value;
  };
}

// With wrap disabled, a narrow character can overwrite the second cell
// of a wide one at the right edge. A later resize may leave that pair in
// the middle of a line. Recreate the original overwrite at the margin,
// then move both cells together so the rest of the prompt stays aligned.
export function wideOverwrite(
  core: LinkSource | undefined,
  wide: Pen,
  last: Pen,
  x: number,
  cols: number,
) {
  const paint = (cell: Pen) => {
    const text = cell.getChars();
    const link = text && hyperlink(core, cell);
    return (
      style(cell, { linked: !!link, blank: !text }) +
      link +
      (text || " ") +
      (link ? closeLink : "")
    );
  };
  const pair = paint(wide) + csi + "?7l" + paint(last) + csi + "?7h" + normal;
  const shift = cols - x - 2;
  return shift > 0
    ? csi +
        (cols - 1) +
        "G" +
        pair +
        csi +
        (x + 1) +
        "G" +
        csi +
        shift +
        "P" +
        csi +
        "2C"
    : pair;
}

/**
 * Paint baseline cells once, including rows that will scroll out of view.
 * A post-replay CUP cannot fix attributes or links in scrollback. Use full
 * SGR on a run change (22 clears both bold and dim), and clamp every row
 * to the current width, including overlong ConPTY alternate-buffer lines.
 */
export function paintGrid(
  buffer: IBuffer,
  cols: number,
  start: number,
  core: LinkSource | undefined,
  budget: number,
  normalBlanks?: number[],
) {
  const cell = buffer.getNullCell();
  const cellStyle = runStyle();
  // An alternate buffer can start halfway through a wrapped line. Let the
  // first glyph wrap off a disposable row, which scrolls out during replay.
  const firstWrap =
    buffer.type === "alternate" && buffer.getLine(start)?.isWrapped;
  let body = firstWrap ? csi + cols + "G " : "";
  let ink = normal;
  let url = "";
  let lastLinkId: number | undefined;

  for (let row = start; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const continued = line.isWrapped && (row > start || firstWrap);
    // xterm uses a circular list. Off the end of a full buffer getLine
    // can hand back the oldest row again.
    const following =
      row + 1 < buffer.length ? buffer.getLine(row + 1) : undefined;
    const wraps = following?.isWrapped;
    if (row > start && !continued) {
      if (ink !== normal) body += normal;
      body += "\r\n";
      ink = normal;
    }
    // A wrap can scroll in a new row already filled with the first
    // glyph's background. Erase even default gaps in that case.
    let blanks = 0;
    const flush = (end: boolean) => {
      if (!blanks) return;
      if (ink !== normal || continued) body += csi + blanks + "X";
      if (!end || wraps) {
        // A cursor move alone cannot leave the right edge wrap-pending.
        const distance = end ? blanks - 1 : blanks;
        if (distance) body += csi + distance + "C";
        // A wide glyph one cell short wraps naturally and paints the gap
        // with its own attributes, including any live OSC 8 underline.
        if (end) {
          const first = following?.getCell(0);
          if (first?.getWidth() !== 2) body += " ";
          else if (
            first.getBgColorMode() !== cell.getBgColorMode() ||
            first.getBgColor() !== cell.getBgColor() ||
            first.isInverse() !== cell.isInverse()
          ) {
            // A typed space would shift the wide glyph on reflow.
            // Wrap with the gap's pen, then replace both temporary
            // columns with the real glyph using its own pen.
            body += "\u3000\r";
          }
        }
      }
      blanks = 0;
    };
    for (let x = 0; x < cols; x++) {
      if (body.length > budget) return undefined;
      if (!line.getCell(x, cell) || !cell.getWidth()) continue;
      const over =
        cell.getWidth() === 2 && x + 1 < cols ? line.getCell(x + 1) : undefined;
      if (over?.getWidth() === 1) {
        flush(false);
        if (url) body += closeLink;
        if (continued && x === 0 && cols > 2) body += " ";
        body += wideOverwrite(core, cell, over, x, cols);
        ink = normal;
        url = "";
        lastLinkId = undefined;
        x++;
        continue;
      }
      const text = x + cell.getWidth() > cols ? "" : cell.getChars();
      if (
        normalBlanks &&
        !text &&
        cell.getWidth() === 1 &&
        ((continued && x === 0) ||
          cell.isInverse() ||
          (wraps && x === cols - 1))
      ) {
        normalBlanks.push((row - start) * cols + x);
      }
      const id = text ? linkId(cell) : undefined;
      const href = id === lastLinkId ? url : id ? hyperlink(core, cell) : "";
      const next = cellStyle(cell, !!href, !text);
      if (next !== ink || id !== lastLinkId || text) flush(false);
      if (id !== lastLinkId) {
        if (url) body += closeLink;
        url = href;
        lastLinkId = id;
        body += url;
      }
      if (next !== ink) body += next;
      ink = next;
      if (text) body += text;
      // ECH drops reverse video, even for blanks left by a wide overwrite.
      else if ((continued && x === 0) || cell.isInverse()) body += " ";
      else blanks++;
    }
    flush(true);
  }
  if (url) body += closeLink;
  if (ink !== normal) body += normal;
  return body.length <= budget ? body : undefined;
}
