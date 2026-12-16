import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CliAgentLaunchService } from "../src/agent-launch";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { ClaudeChannel } from "../src/protocols/claude-channel";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cli 终端 参数 "));
});
afterEach(async () =>
  rm(root, { recursive: true, force: true, maxRetries: 4 }),
);

const prompt = '--model="quoted name" "two words"\nC:\\项目 记录\\';
const cases = [
  { kind: "variadic", args: ["--disallowedTools", "Agent"] },
  { kind: "terminated", args: ["--disallowedTools", "Agent", "--"] },
  {
    kind: "value",
    args: ["--append-system-prompt", "--", "--disallowedTools", "Agent"],
  },
  {
    kind: "nested",
    args: ["exec", "--", "claude", "--disallowedTools", "Agent"],
  },
  { kind: "external", args: ["--settings", "my settings.json"] },
];

it.each(cases)(
  "keeps the Claude message on stdin with $kind options",
  async ({ args }) => {
    const program = join(root, "chat.cjs");
    await writeFile(
      program,
      [
        'require("node:readline").createInterface({input:process.stdin}).once("line", line => {',
        "  console.log(JSON.stringify({ argv: process.argv.slice(2), message: JSON.parse(line) }));",
        "});",
      ].join("\n"),
    );
    const channel = new ClaudeChannel(program, args, root);
    try {
      const input = {
        type: "user",
        message: { role: "user", content: prompt },
      };
      channel.send(input);
      const frame = await channel.events.take(AbortSignal.timeout(3000));
      expect(frame.message).toEqual(input);
      expect(frame.argv.slice(-args.length)).toEqual(args);
      expect(frame.argv).not.toContain(prompt);
    } finally {
      channel.close();
    }
  },
);

it.each(cases)(
  "preserves explicit $kind arguments across a Claude terminal ticket",
  async ({ kind, args }) => {
    const program = join(
      root,
      (kind === "external" ? "custom" : "claude") + ".cjs",
    );
    await writeFile(program, "");
    const service = new ConnectionService(
      new ConnectionStore(root),
      async () => {},
    );
    const launcher = new CliAgentLaunchService(service);
    // Terminal launch accepts argv. The prompt is explicit here, unlike the
    // structured chat path, which never appends a positional prompt.
    const argv = [
      ...args,
      ...(["terminated", "external"].includes(kind) ? [] : ["--"]),
      prompt,
    ];
    try {
      const { preferences } = await launcher.catalog();
      await launcher.save({
        ...preferences,
        overrides: {
          claude: {
            surface: "terminal",
            executable: program,
            args: argv,
            approvalMode: "own",
          },
        },
      });
      const ticket = await launcher.resolve(
        { agentId: "claude", surface: "terminal" },
        { projectId: "test", authorizeTerminal() {} },
      );
      if (ticket.surface !== "terminal") throw new Error("Expected terminal");
      const launch = await launcher.redeem(ticket.ticket, "test");
      expect(launch.args).toEqual([program, ...argv]);
    } finally {
      service.close();
    }
  },
);
