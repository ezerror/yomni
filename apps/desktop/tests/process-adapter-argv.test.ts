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

const forwarded = ["--disallowedTools", "Agent", "--", "Reply OK"];

it.runIf(process.platform === "win32").each([
  { mode: "pty", variant: "literals", args: literals },
  { mode: "pipe", variant: "literals", args: literals },
  { mode: "pty", variant: "ps1", args: forwarded },
  { mode: "pty", variant: "function", args: forwarded },
  { mode: "pty", variant: "cmd", args: forwarded },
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
  async ({ mode, args, variant }) => {
    const root = await mkdtemp(join(tmpdir(), "terminal 参数 "));
    try {
      const path = join(root, "argv probe.cjs");
      await writeFile(
        path,
        "require('node:fs').writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));",
      );
      const system = join(process.env.SystemRoot!, "System32");
      let executable = process.execPath;
      let prefix = [path];
      if (variant === "ps1" || variant === "function") {
        const script = join(root, "forward args.ps1");
        const forward = "& $env:YOMNI_TEST_NODE 'argv probe.cjs' @args";
        const run = variant === "ps1"
          ? forward
          : `function Invoke-TestForwarder { ${forward} }\r\nInvoke-TestForwarder @args`;
        await writeFile(script, "$ErrorActionPreference = 'Stop'\r\n" + run + "\r\nexit $LASTEXITCODE\r\n");
        executable = join(
          system,
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        );
        prefix = ["-NoProfile", "-NonInteractive", "-File", script];
      } else if (variant === "cmd") {
        await writeFile(
          join(root, "forward.cmd"),
          '@"%YOMNI_TEST_NODE%" "argv probe.cjs" %*\r\n',
        );
        executable = join(system, "cmd.exe");
        prefix = ["/d", "/c", "forward.cmd"];
      }
      let finish!: (code: number | null) => void;
      const exited = new Promise<number | null>((resolve) => {
        finish = resolve;
      });
      let transcript = "";
      const handle = await startProcess(
        {
          mode,
          executable,
          args: [...prefix, ...args],
          cwd: root,
          env: { ELECTRON_RUN_AS_NODE: "1", YOMNI_TEST_NODE: process.execPath },
        },
        {
          output(_channel, data) {
            transcript = (transcript + data).slice(-2048);
          },
          exit: finish,
        },
        worker(),
      );
      const timeout = setTimeout(() => handle.stop(), 10_000);
      try {
        const exitCode = await exited;
        expect(exitCode, transcript || "argument probe failed").toBe(0);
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
