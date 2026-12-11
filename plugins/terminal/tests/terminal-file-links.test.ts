import { mkdtemp, mkdir, realpath, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { expect, test, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { resolveTerminalFile } from "../src/terminal-link-target";
import { trackTerminalLinkDirectories } from "../ui/terminal-link-directories";
import {
  terminalFileCandidates,
  terminalOutputLinks,
  terminalOscDirectory,
  terminalOscTarget,
} from "../ui/terminal-links";

test("detects Codex filenames, paths with spaces and source positions", () => {
  const row = String.raw`Edited index.html (+4 -7) C:\Task Folder\main.ts:12:4`;
  const links = terminalFileCandidates(row);
  expect(links.map(({ location }) => location)).toEqual([
    { path: "./index.html" },
    { path: String.raw`C:\Task Folder\main.ts`, line: 12, column: 4 },
  ]);
  expect(links.map(({ start, end }) => row.slice(start, end))).toEqual([
    "index.html",
    String.raw`C:\Task Folder\main.ts:12:4`,
  ]);
  expect(terminalFileCandidates('see [source](./src/main.ts#L12) and "./My Project/app.ts":3')[1]?.location)
    .toEqual({ path: "./My Project/app.ts", line: 3 });
});

test("uses the OSC 8 destination and keeps web paths out of the file provider", () => {
  expect(terminalFileCandidates("open https://example.com/docs/main.ts and file:///C:/src/app.ts#L2"))
    .toEqual([expect.objectContaining({ location: { path: "C:/src/app.ts", line: 2 } })]);
  expect(terminalOscTarget("file:///C:/My%20Project/index.html")).toEqual({
    kind: "file", location: { path: "C:/My Project/index.html" },
  });
  expect(terminalOscTarget("https://example.com")).toEqual({
    kind: "web", url: "https://example.com/",
  });
  expect(terminalOscTarget("javascript:alert(1)")).toBeUndefined();
});

test("keeps dotted directories with spaces together at either end of a link", () => {
  const target = String.raw`C:\Task Folder\v1.2 reports\result.json`;
  const row = `wrote ${target}#l11c4-13c7 and reviewed it`;
  const [link] = terminalFileCandidates(row);
  expect(link?.location).toEqual({ path: target, line: 11, column: 4, endLine: 13, endColumn: 7 });
  expect(row.slice(link?.start, link?.end)).toBe(`${target}#l11c4-13c7`);
  expect(terminalFileCandidates("wrote /tmp/v1.2 reports/result.json")).toHaveLength(1);
  expect(terminalFileCandidates("first ./note.ts:12:4 ; second ./note.ts:17:8").map(({ location }) => location))
    .toEqual([
      { path: "./note.ts", line: 12, column: 4 },
      { path: "./note.ts", line: 17, column: 8 },
    ]);
});

test("expands short and lowercase OSC 8 ranges without changing encoded filenames", () => {
  expect(terminalOscTarget("file:///C:/v1.2%20reports/result.json#L11-13")).toEqual({
    kind: "file", location: { path: "C:/v1.2 reports/result.json", line: 11, endLine: 13 },
  });
  expect(terminalOscTarget("./result.json#l11c4-l13c7")).toEqual({
    kind: "file", location: { path: "./result.json", line: 11, column: 4, endLine: 13, endColumn: 7 },
  });
  expect(terminalOscTarget("file:///C:/v1.2%20reports/result%3A12")).toEqual({
    kind: "file", location: { path: "C:/v1.2 reports/result:12" },
  });
});

test("resolves relative file links in the terminal's reported directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-terminal-link-"));
  try {
    const child = join(directory, "child folder");
    const file = join(child, "index.html");
    await mkdir(child);
    await writeFile(file, "<title>Terminal link</title>");
    const signal = new AbortController().signal;
    expect(await resolveTerminalFile("./index.html", directory, { workingDirectory: child, signal }))
      .toEqual({ path: await realpath(file), kind: "file" });
    expect(await resolveTerminalFile("./index.html", directory, { workingDirectory: "relative", signal }))
      .toBeUndefined();
    expect(await resolveTerminalFile(".", directory, { workingDirectory: child, signal }))
      .toEqual({ path: await realpath(child), kind: "directory" });
    expect(terminalOscDirectory("file://terminal-host/C:/My%20Project"))
      .toBe("C:/My Project");
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("older scrollback keeps the directory in which its link was printed", () => {
  let line = 0;
  let report!: (value: string) => boolean;
  const terminal = {
    parser: {
      registerEscHandler() {
        return { dispose() {} };
      },
      registerOscHandler(_command: number, callback: typeof report) {
        report = callback;
        return { dispose() {} };
      },
    },
    buffer: {
      active: { type: "normal", baseY: 0, cursorY: 0, cursorX: 0, getLine() {} },
      onBufferChange() { return { dispose() {} }; },
    },
    onResize() { return { dispose() {} }; },
    registerMarker() {
      return {
        line,
        isDisposed: false,
        dispose() { this.isDisposed = true; },
      };
    },
  } as unknown as Terminal;
  const directories = trackTerminalLinkDirectories(terminal);
  report("file:///C:/Project");
  line = 5;
  report("file:///C:/Project/child");
  expect(directories.at(2)).toBe("C:/Project");
  expect(directories.at(6)).toBe("C:/Project/child");
  directories.clear();
  expect(directories.at(6)).toBeUndefined();
  directories.dispose();
});

test("keeps file link directories across same-row changes, alternate screen and RIS", async () => {
  vi.stubGlobal("self", globalThis);
  const { Terminal: Xterm } = createRequire(import.meta.url)("@xterm/xterm") as typeof import("@xterm/xterm");
  const terminal = new Xterm({ cols: 80, rows: 10, allowProposedApi: true });
  const directories = trackTerminalLinkDirectories(terminal);
  let provider: import("@xterm/xterm").ILinkProvider | undefined;
  const used: (string | undefined)[] = [];
  const installed = terminalOutputLinks({
    buffer: terminal.buffer,
    registerLinkProvider(value) {
      provider = value;
      return { dispose() {} };
    },
  } as Terminal, (_event, _file, row, column) => used.push(directories.at(row, column)));
  const write = (text: string) => new Promise<void>((done) => terminal.write(text, done));
  const report = (name: string) => `\x1b]7;file:///C:/${name}\x07`;
  const clickRow = (row: number) =>
    provider!.provideLinks(row, (links) => {
      for (const link of links ?? []) link.activate({} as MouseEvent, link.text);
    });
  try {
    await write(report("first") + "early ./note.ts:2:3 ; " + report("second") +
      "middle ./note.ts:8:4\r\n");
    await write("\x1b[?1049h" + report("full-screen") + "inside ./note.ts:1:1");
    clickRow(2);
    await write("\x1b[?1049l" + "back ./note.ts:3:5");
    clickRow(1);
    clickRow(2);
    await write("\x1bcafter-reset ./note.ts:4:6");
    clickRow(1);
    expect(used).toEqual([
      "C:/full-screen",
      "C:/first",
      "C:/second",
      "C:/full-screen",
      "C:/full-screen",
    ]);
  } finally {
    installed.dispose();
    directories.dispose();
    terminal.dispose();
    vi.unstubAllGlobals();
  }
});

test("keeps old link directories when the normal buffer reflows behind the alternate screen", async () => {
  vi.stubGlobal("self", globalThis);
  const { Terminal: Xterm } = createRequire(import.meta.url)("@xterm/xterm") as typeof import("@xterm/xterm");
  const terminal = new Xterm({ cols: 80, rows: 12, allowProposedApi: true });
  const directories = trackTerminalLinkDirectories(terminal);
  const write = (text: string) => new Promise<void>((done) => terminal.write(text, done));
  try {
    await write("\x1b]7;file:///C:/before\x07first.ts\r\n" + "filler ".repeat(7) + "old.ts\r\n");
    await write("\x1b[?1049h\x1b]7;file:///C:/after\x07inside.ts");
    terminal.resize(35, 12);
    await write("\x1b[?1049lnew.ts");

    const buffer = terminal.buffer.active;
    expect(buffer.getLine(2)?.translateToString(true)).toContain("old.ts");
    expect(buffer.getLine(3)?.translateToString(true)).toBe("new.ts");
    expect(directories.at(2, 14)).toBe("C:/before");
    expect(directories.at(3, 0)).toBe("C:/after");
  } finally {
    directories.dispose();
    terminal.dispose();
    vi.unstubAllGlobals();
  }
});
