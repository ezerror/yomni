import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startProcess } from "../src/main/processes/process-adapter";
import { ptyWorker } from "./fixtures/pty-worker";

const worker = ptyWorker();

const literals = [
  'say "hi" to "bob"',
  'line1 "a"\nline2 "b c"',
  'path C:\\dir\\" end "q"',
  'a "" b',
  'a"b',
  'a"b c"d',
  '"fix the login bug"',
  '"with\ttabs"',
  "look in C:\\dir\\",
  "look in C:\\dir\\\n",
  "C:\\no-space\\",
  "C:\\no-space\\\n",
  'model_reasoning_effort="high"',
  'model="true"',
  'model="42"',
  'model="a\\"b"',
  '{"fastMode":false,"theme":"light","env":{"KEEP":"yes"}}',
  'Fix " --debug " thanks',
  "",
  "中文 🐾",
  "a & b",
  "--",
  "--literal",
  ...Array.from({ length: 8 }, (_, n) => "\\".repeat(n)).flatMap((slashes) => [
    '"left ' + slashes + '"right"',
    "a" + slashes + '"b',
    "space at end " + slashes,
    "tail" + slashes,
  ]),
];

it.runIf(process.platform === "win32").each([
  { mode: "pty", variant: "literals", args: literals },
  { mode: "pipe", variant: "literals", args: literals },
  {
    mode: "pty",
    variant: "resume",
    args: ["resume", "thread-1", "--", "normal prompt"],
  },
  {
    mode: "pty",
    variant: "variadic",
    args: ["--disallowedTools", "Agent", "--", '"one prompt"'],
  },
  {
    mode: "pty",
    variant: "value",
    args: [
      "--append-system-prompt",
      "--",
      "--disallowedTools",
      "Agent",
      "--",
      '"one prompt"',
    ],
  },
  {
    mode: "pty",
    variant: "nested",
    args: ["exec", "--", "claude", "--", '"one prompt"'],
  },
] as const)(
  "delivers literal arguments to a real Windows $mode child ($variant)",
  async ({ mode, args }) => {
    const root = await mkdtemp(join(tmpdir(), "terminal 参数 "));
    try {
      const path = join(root, "argv probe.cjs");
      await writeFile(
        path,
        "require('node:fs').writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));",
      );
      let finish!: (code: number | null) => void;
      const exited = new Promise<number | null>((resolve) => {
        finish = resolve;
      });
      const handle = await startProcess(
        {
          mode,
          executable: process.execPath,
          args: [path, ...args],
          cwd: root,
          env: { ELECTRON_RUN_AS_NODE: "1" },
        },
        { output() {}, exit: finish },
        worker(),
      );
      const timeout = setTimeout(() => handle.stop(), 10_000);
      try {
        expect(await exited).toBe(0);
        expect(
          JSON.parse(await readFile(join(root, "args.json"), "utf8")),
        ).toEqual(args);
      } finally {
        clearTimeout(timeout);
      }
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 4 });
    }
  },
  15_000,
);
