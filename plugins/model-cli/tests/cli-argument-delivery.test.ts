import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CliAgentLaunchService, resolveAgentLaunchInput } from "../src/agent-launch";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { ClaudeChannel } from "../src/protocols/claude-channel";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cli 终端 参数 "));
  vi.stubEnv("PATH", root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
});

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

const terminalCases = [
  { kind: "variadic", program: "claude", args: ["--disallowedTools", "Agent"], separate: true },
  { kind: "terminated", program: "claude", args: ["--disallowedTools", "Agent", "--"], separate: false },
  { kind: "value", program: "claude", args: ["--append-system-prompt", "--", "--disallowedTools", "Agent"], separate: true },
  { kind: "nested", program: "mise", args: ["exec", "--", "claude", "--disallowedTools", "Agent"], separate: true },
  { kind: "external", program: "happy", args: ["--disallowedTools", "Agent"], separate: false },
  { kind: "nested terminated", program: "mise", args: ["exec", "--", "claude", "--disallowedTools", "Agent", "--"], separate: false },
  { kind: "nested grok", program: "mise", args: ["exec", "--", "grok"], separate: true },
  { kind: "grok", program: "grok", args: ["--"], separate: false },
  { kind: "equals", program: "claude", args: ["--system-prompt=--", "--"], separate: false },
  { kind: "required value", program: "claude", args: ["--model", "--", "--effort", "high"], separate: true },
];
const scope = { projectId: "test", authorizeTerminal() {} };
async function setupAgent(agentId: string, program: string, args: string[]) {
  const executable = join(root, program + ".cjs");
  await writeFile(executable, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
  const service = new ConnectionService(new ConnectionStore(root), async () => {});
  const launcher = new CliAgentLaunchService(service);
  const { preferences } = await launcher.catalog();
  await launcher.save({
    ...preferences, overrides: { [agentId]: { surface: "terminal", executable, args, approvalMode: "own" } },
  });
  return { service, launcher, executable };
}

it.each(terminalCases)(
  "delivers a one-shot initial prompt for $kind to the terminal program",
  async ({ kind, program, args, separate }) => {
    const agentId = kind.endsWith("grok") ? "grok" : "claude";
    const { service, launcher } = await setupAgent(agentId, program, args);
    const initialPrompt = program === "happy" ? "Reply OK" : prompt;
    try {
      const ticket = await launcher.resolve(resolveAgentLaunchInput.parse({
        agentId, surface: "terminal", initialPrompt,
      }), scope);
      if (ticket.surface !== "terminal") throw new Error("Expected terminal");
      expect(JSON.stringify(ticket)).not.toContain(JSON.stringify(initialPrompt));
      const launch = await launcher.redeem(ticket.ticket, "test");
      const received = execFileSync(launch.executable, [...launch.args], { encoding: "utf8", windowsHide: true });
      expect(JSON.parse(received)).toEqual([...args, ...(separate ? ["--"] : []), initialPrompt]);
      await expect(launcher.redeem(ticket.ticket, "test")).rejects.toThrow(/expired/);
      const retry = await launcher.resolve({ agentId, surface: "terminal" }, scope);
      if (retry.surface !== "terminal") throw new Error("Expected terminal");
      expect((await launcher.redeem(retry.ticket, "test")).args.slice(1)).toEqual(args);
      expect((await launcher.catalog()).preferences.overrides[agentId]?.args).toEqual(args);
    } finally {
      service.close();
    }
  },
);

it("rejects implicit, invalid and resumed prompt delivery", async () => {
  const { service, launcher } = await setupAgent("claude", "claude", []);
  const request = { agentId: "claude", surface: "terminal", initialPrompt: "Reply OK" } as const;
  try {
    for (const initialPrompt of ["", "  ", "a\0b", "a".repeat(4097)])
      expect(resolveAgentLaunchInput.safeParse({ ...request, initialPrompt }).success).toBe(false);
    await expect(launcher.resolve({ ...request, surface: "chat" }, scope)).rejects.toThrow(/prompt/i);
    await expect(launcher.resolve({ ...request, continueConversation: true }, scope)).rejects.toThrow(/prompt/i);
    await expect(launcher.resolve({ ...request, agentId: "codex" }, scope)).rejects.toThrow(/prompt/i);
    await expect(launcher.resolve({ ...request, surface: undefined }, scope)).rejects.toThrow(/prompt/i);
    await expect(launcher.resolve(request, {
      ...scope, authorizeTerminal() { throw new Error("no terminal"); },
    })).rejects.toThrow("no terminal");
  } finally {
    service.close();
  }
});

it("does not redirect a prompt when the configured command has changed or resumes a session", async () => {
  const { service, launcher, executable } = await setupAgent("claude", "claude", []);
  const request = { agentId: "claude", surface: "terminal", initialPrompt: "Reply OK" } as const;
  try {
    const ticket = await launcher.resolve(request, scope);
    if (ticket.surface !== "terminal") throw new Error("Expected terminal");
    const { preferences } = await launcher.catalog();
    await launcher.save({
      ...preferences, overrides: { claude: { executable, args: ["--resume", "saved"], approvalMode: "own" } },
    });
    await expect(launcher.redeem(ticket.ticket, "test")).rejects.toThrow(/changed/i);
    await expect(launcher.resolve(request, scope)).rejects.toThrow(/prompt/i);
  } finally {
    service.close();
  }
});

it("only resolves the selected program when issuing and redeeming a terminal ticket", async () => {
  const { service, launcher, executable } = await setupAgent("claude", "claude", []);
  const find = vi.spyOn(service, "findAgentExecutable");
  try {
    const ticket = await launcher.resolve({ agentId: "claude", surface: "terminal" }, scope);
    if (ticket.surface !== "terminal") throw new Error("Expected terminal");
    await launcher.redeem(ticket.ticket, "test");
    expect(find.mock.calls.map(([command]) => command).filter((command) => command !== "claude")).toEqual([
      executable, executable,
    ]);
    find.mockClear();
    await launcher.catalog();
    expect(find.mock.calls.some(([name]) => name === "grok")).toBe(true);
  } finally {
    service.close();
  }
});

it.each([
  ["claude", ["--model"], "hello"],
  ["happy", [], "--option"],
  ["mise", ["exec", "--", "other"], "hello"],
  ["unknown", [], "hello"],
] as const)("does not guess the prompt position in %s with %j", async (program, args, initialPrompt) => {
  const { service, launcher } = await setupAgent("claude", program, [...args]);
  try {
    await expect(launcher.resolve({ agentId: "claude", surface: "terminal", initialPrompt }, scope))
      .rejects.toThrow(/prompt/i);
  } finally {
    service.close();
  }
});
