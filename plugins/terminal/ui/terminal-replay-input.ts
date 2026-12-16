import type { Terminal } from "@xterm/xterm";

// xterm sends automatic query replies through onData, the same channel as
// keystrokes. A replayed probe may have timed out or been answered already.
// Consume the probe in the parser so a genuine key (e.g. modified F3, which
// can look exactly like a cursor report) is still delivered during replay.
export function bindTerminalInput(
  terminal: Pick<Terminal, "parser" | "onData">,
  replaying: () => boolean,
  send: (data: string) => void,
) {
  const parser = terminal.parser;
  const handlers = [
    parser.registerCsiHandler({ final: "c" }, replaying),
    parser.registerCsiHandler({ prefix: ">", final: "c" }, replaying),
    parser.registerCsiHandler({ final: "n" }, replaying),
    parser.registerCsiHandler({ prefix: "?", final: "n" }, replaying),
    parser.registerCsiHandler({ intermediates: "$", final: "p" }, replaying),
    parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, replaying),
    parser.registerCsiHandler({ final: "t" }, ([op]) =>
      replaying() && (op === 14 || op === 16 || op === 18)),
    parser.registerDcsHandler({ intermediates: "$", final: "q" }, replaying),
    terminal.onData((data) => {
      // A single OSC can mix palette updates with queries. Preserve the
      // updates and suppress only the complete RGB report emitted by xterm.
      if (replaying() && /^\x1b\](?:1[012]|4;\d{1,3});rgb:[\da-f]{4}\/[\da-f]{4}\/[\da-f]{4}\x1b\\$/i.test(data)) return;
      send(data);
    }),
  ];
  return { dispose: () => handlers.forEach((handler) => handler.dispose()) };
}
