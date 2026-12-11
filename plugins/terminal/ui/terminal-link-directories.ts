import type { IBuffer, IMarker, Terminal } from "@xterm/xterm";
import { terminalOscDirectory } from "../shared/terminal-osc-directory";

interface DirectoryHistory {
  beforeFirst?: string | undefined;
  markers: { marker: IMarker; column: number; path: string }[];
}

function position(buffer: IBuffer) {
  return { row: buffer.baseY + buffer.cursorY, column: buffer.cursorX };
}

/** Use a logical text offset so wrapping a row does not move its cwd boundary. */
function logicalPosition(buffer: IBuffer, row: number, column: number) {
  let start = row;
  while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
  let offset = 0;
  for (let line = start; line < row; line++)
    offset += buffer.getLine(line)?.translateToString(true).length ?? 0;
  return {
    row: start,
    column: column === Infinity
      ? column
      : offset + (column ? buffer.getLine(row)?.translateToString(false, 0, column).length ?? column : 0),
  };
}

/** xterm moves markers with scrollback. A redraw can insert a mark above an older one. */
function directoryAt(history: DirectoryHistory, row: number, column: number) {
  while (history.markers[0]?.marker.isDisposed)
    history.beforeFirst = history.markers.shift()!.path;
  let nearest = history.beforeFirst;
  let nearestRow = -1;
  let nearestColumn = -1;
  for (const entry of history.markers) {
    const line = entry.marker.line;
    if (entry.marker.isDisposed || line > row || (line === row && entry.column > column))
      continue;
    if (line < nearestRow || (line === nearestRow && entry.column < nearestColumn))
      continue;
    nearest = entry.path;
    nearestRow = line;
    nearestColumn = entry.column;
  }
  return nearest;
}

export function trackTerminalLinkDirectories(terminal: Terminal) {
  let directory: string | undefined;
  let normalCursor: ReturnType<typeof position> | undefined;
  const normal: DirectoryHistory = { markers: [] };
  const alternate: DirectoryHistory = { markers: [] };
  const reset = (history: DirectoryHistory, baseline?: string) => {
    for (const { marker } of history.markers) marker.dispose();
    history.markers.length = 0;
    history.beforeFirst = baseline;
  };
  const remember = (path: string, at = position(terminal.buffer.active)) => {
    const active = terminal.buffer.active;
    const history = active.type === "alternate" ? alternate : normal;
    at = logicalPosition(active, at.row, at.column);
    if (directoryAt(history, at.row, at.column) === path) return;
    const marker = terminal.registerMarker(at.row - position(active).row);
    if (!marker || marker.isDisposed) return;
    const last = history.markers.at(-1);
    if (last?.marker.line === marker.line && last.column === at.column) {
      last.path = path;
      marker.dispose();
    } else history.markers.push({ marker, column: at.column, path });
  };
  const screen = terminal.buffer.onBufferChange((buffer) => {
    if (buffer.type === "alternate") {
      normalCursor = position(terminal.buffer.normal);
      reset(alternate, directory);
    } else if (normalCursor) {
      // The normal buffer's cursor is restored after xterm announces DEC 1049.
      if (directory) remember(directory, normalCursor);
      normalCursor = undefined;
      reset(alternate);
    }
  });
  const resize = terminal.onResize(() => {
    // xterm reflows the inactive normal buffer too, before firing onResize.
    if (normalCursor) normalCursor = position(terminal.buffer.normal);
  });
  const fullReset = terminal.parser.registerEscHandler({ final: "c" }, () => {
    reset(normal, directory);
    reset(alternate);
    normalCursor = undefined;
    return false;
  });
  const report = terminal.parser.registerOscHandler(7, (value) => {
    const next = terminalOscDirectory(value);
    if (next) {
      directory = next;
      remember(next);
    }
    return true;
  });
  const clear = () => {
    reset(normal);
    reset(alternate);
    directory = undefined;
    normalCursor = undefined;
  };
  return {
    clear,
    at(row?: number, column = Infinity) {
      if (row === undefined) return directory;
      const buffer = terminal.buffer.active;
      const logical = logicalPosition(buffer, row, column);
      return directoryAt(buffer.type === "alternate" ? alternate : normal, logical.row, logical.column);
    },
    dispose() {
      screen.dispose();
      resize.dispose();
      fullReset.dispose();
      report.dispose();
      clear();
    },
  };
}
