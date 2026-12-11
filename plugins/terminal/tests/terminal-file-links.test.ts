import { mkdtemp, mkdir, realpath, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { resolveTerminalFile } from "../src/terminal-link-target";
import { trackTerminalLinkDirectories } from "../ui/terminal-link-directories";
import {
  terminalFileCandidates,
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
      registerOscHandler(_command: number, callback: typeof report) {
        report = callback;
        return { dispose() {} };
      },
    },
    buffer: { active: { type: "normal" } },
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
