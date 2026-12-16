import { Terminal } from "@xterm/xterm";
import { expect, test } from "vitest";
import { bindTerminalInput } from "../ui/terminal-replay-input";

const queries = "\x1b[c\x1b[>c\x1b[5n\x1b[6n\x1b[?6n\x1b[4$p\x1b[?25$p\x1bP$qm\x1b\\";

test("back-to-back history and live queries in the xterm write queue are answered only when live", async () => {
  const terminal = new Terminal({ allowProposedApi: true });
  const sent: string[] = [];
  let replaying = false;
  const input = bindTerminalInput(terminal, () => replaying, (s) => sent.push(s));
  try {
    const write = (s: string) => new Promise<void>((done) => terminal.write(s, done));
    await write(queries);
    const expected = sent.splice(0);
    expect(expected).toHaveLength(8);
    for (let i = 0; i < 2; i++) {
      terminal.write("", () => { replaying = true; });
      terminal.write("a\x1b[3");
      terminal.write("1m" + queries, () => { replaying = false; });
    }
    await write("!");
    expect(sent).toEqual([]);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("aa!");
    await write(queries);
    expect(sent).toHaveLength(expected.length);
    input.dispose();
    await write(queries);
    expect(sent).toHaveLength(expected.length);
  } finally {
    terminal.dispose();
  }
});

test("replayed color replies cannot prefix input, even when a key resembles a cursor report", () => {
  const terminal = new Terminal({ allowProposedApi: true });
  const sent: string[] = [];
  let replaying = true;
  const input = bindTerminalInput(terminal, () => replaying, (s) => sent.push(s));
  try {
    const reports = ["10", "11", "12", "4;123"].map((id) => "\x1b]" + id + ";rgb:1919/1b1b/2020\x1b\\");
    const keys = ["\x1b[1;2R", "中", "test", "\r", "rgb:1234/abcd/0000"];
    for (const data of [...reports, ...keys]) terminal.input(data);
    expect(sent.splice(0)).toEqual(keys);
    replaying = false;
    for (const data of reports) terminal.input(data);
    expect(sent).toEqual(reports);
  } finally {
    input.dispose();
    terminal.dispose();
  }
});
