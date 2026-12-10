import type { IMarker, Terminal } from "@xterm/xterm";
import { terminalOscDirectory } from "./terminal-links";

export function trackTerminalLinkDirectories(terminal: Terminal) {
  let directory: string | undefined;
  let beforeMarkers: string | undefined;
  const markers: { marker: IMarker; path: string }[] = [];
  const trim = () => {
    while (markers[0]?.marker.isDisposed)
      beforeMarkers = markers.shift()!.path;
  };
  const clear = () => {
    for (const { marker } of markers) marker.dispose();
    markers.length = 0;
    directory = undefined;
    beforeMarkers = undefined;
  };
  const report = terminal.parser.registerOscHandler(7, (value) => {
    const next = terminalOscDirectory(value);
    if (!next || next === directory) return true;
    directory = next;
    trim();
    const marker = terminal.registerMarker(0);
    if (marker) {
      const last = markers.at(-1);
      if (last?.marker.line === marker.line) {
        last.path = next;
        marker.dispose();
      } else markers.push({ marker, path: next });
    }
    return true;
  });
  return {
    clear,
    at(row?: number) {
      if (row === undefined || terminal.buffer.active.type === "alternate")
        return directory;
      trim();
      for (let index = markers.length - 1; index >= 0; index--) {
        const entry = markers[index]!;
        if (entry.marker.line <= row) return entry.path;
      }
      return beforeMarkers;
    },
    dispose() {
      report.dispose();
      clear();
    },
  };
}
