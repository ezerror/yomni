import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { NativePiRuntime, type NativePiOptions } from "../../src/pi/native-runtime";
import { PiPackageStore } from "../../src/pi/package-store";
import { piCommand } from "../../src/pi/native-process";
import { PiOwner } from "../../src/pi/owner";
import { externalPi } from "./native-fixture";
import type {
  AgentEvent,
  AgentRuntimeDependencies,
  ModelRequest,
} from "@yomni/contracts";

const assets = resolve("assets/pi");
async function fixture(
  dependencies: AgentRuntimeDependencies,
  extra: Partial<NativePiOptions> = {},
) {
  const storage = await mkdtemp(join(tmpdir(), "yomni-pi-native-"));
  const nativeHome = join(storage, "native");
  const cliHome = join(storage, "cli-home");
  await mkdir(nativeHome);
  await mkdir(cliHome);
  const packages = new PiPackageStore(nativeHome, async () => externalPi, () => cliHome);
  return {
    storage,
    cliHome,
    packages,
    runtime: new NativePiRuntime(dependencies, {
      storage,
      assets,
      packages,
      approve: async () => false,
      interaction: async () => undefined,
      ...extra,
    }),
  };
}
function request(
  messages: ModelRequest["messages"] = [
    {
      id: "user",
      role: "user",
      content: "hello",
      createdAt: new Date().toISOString(),
    },
  ],
): ModelRequest {
  return {
    sessionId: "native-test" as ModelRequest["sessionId"],
    runId: "native-run" as ModelRequest["runId"],
    messages,
    tools: [],
    signal: new AbortController().signal,
  };
}
describe("full Pi Coding Agent RPC", () => {
  it.each(["recovered", "exhausted"] as const)(
    "tracks a Pi bridge connection error through native retry (%s)",
    async (outcome) => {
      const testAssets = await mkdtemp(join(tmpdir(), "pi-retry-"));
      const source = await readFile(join(assets, "yomni-bridge.mjs"), "utf8");
      // Only the isolated Pi child sees this fault. On recovery it reaches the real loopback bridge.
      await writeFile(join(testAssets, "yomni-bridge.mjs"), `
        const localFetch = globalThis.fetch;
        let attempts = 0;
        globalThis.fetch = async (url, init) => {
          if (String(url).endsWith("/model") && (++attempts === 1 || ${outcome === "exhausted"}))
            throw new TypeError("fetch failed", {
              cause: Object.assign(new Error("private-connection-detail"), { code: "ECONNREFUSED" })
            });
          return localFetch(url, init);
        };
        ${source}
      `);
      const diagnostics: unknown[] = [];
      let calls = 0;
      const fx = await fixture({
        model: {
          async *stream() {
            calls++;
            yield { type: "text-delta", text: "recovered" };
            yield { type: "completed" };
          },
        },
      }, {
        assets: testAssets,
        diagnostic: (event, session) => {
          diagnostics.push({ ...event, session });
        },
      });
      await writeFile(join(fx.packages.home, "settings.json"), JSON.stringify({
        retry: { enabled: true, maxRetries: 1, baseDelayMs: 10 },
      }));
      const input = request();
      const run = async () => {
        const events: AgentEvent[] = [];
        for await (const event of fx.runtime.run(input)) events.push(event);
        return events;
      };
      if (outcome === "recovered") {
        expect((await run()).filter((e) => e.type === "completed")).toHaveLength(1);
        expect(calls).toBe(1);
      } else {
        await expect(run()).rejects.toThrow("MODEL_CONNECTION_UNAVAILABLE");
        await expect(run()).rejects.toThrow("unconfirmed result");
        expect(calls).toBe(0);
      }
      const failure = expect.objectContaining({
        operation: "cli.pi.bridge.connect", code: "ECONNREFUSED", session: "native-test",
      });
      expect(diagnostics).toEqual([
        failure,
        expect.objectContaining({ operation: "cli.pi.retry.start", attempt: 1 }),
        ...(outcome === "exhausted" ? [failure] : []),
        expect.objectContaining({ operation: "cli.pi.retry." + outcome, attempt: 1 }),
      ]);
      expect(JSON.stringify(diagnostics)).not.toContain("private-connection-detail");
    }, 30000,
  );

  it.each([
    ["http", 'new Response(JSON.stringify({ error: "rejected" }), { status: 503 })', { status: 503 }],
    ["read", 'new Response("")', { code: "Error" }],
    ["decode", 'new Response("private-malformed-record\\n")', { code: "SyntaxError" }],
  ] as const)("distinguishes Pi bridge %s failure before model invocation", async (stage, response, expected) => {
    const testAssets = await mkdtemp(join(tmpdir(), "pi-bridge-"));
    const source = await readFile(join(assets, "yomni-bridge.mjs"), "utf8");
    await writeFile(join(testAssets, "yomni-bridge.mjs"), `
      const localFetch = globalThis.fetch;
      globalThis.fetch = async (url, init) =>
        String(url).endsWith("/model") ? ${response} : localFetch(url, init);
      ${source}
    `);
    const diagnostics: unknown[] = [];
    const fx = await fixture({
      model: { async *stream() { throw new Error("unexpected invocation"); } },
    }, { assets: testAssets, diagnostic: (event) => diagnostics.push(event) });
    await writeFile(join(fx.packages.home, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
    await expect(async () => {
      for await (const _ of fx.runtime.run(request())) { /* consume */ }
    }).rejects.toThrow(stage === "http" ? "rejected" : "MODEL_CONNECTION_UNAVAILABLE");
    expect(diagnostics).toEqual([expect.objectContaining({ operation: "cli.pi.bridge." + stage, ...expected })]);
    expect(JSON.stringify(diagnostics)).not.toContain("private-malformed-record");
  }, 30000);

  it("keeps upstream Pi failures separate from local transport and redacts their details", async () => {
    const diagnostics: unknown[] = [];
    const fx = await fixture({
      model: {
        async *stream() {
          throw Object.assign(new Error("private-model-detail"), { status: 403, code: "MODEL_CONNECTION_AUTH" });
        },
      },
    }, { diagnostic: (event) => diagnostics.push(event) });
    const run = async () => {
      for await (const _ of fx.runtime.run(request())) { /* consume */ }
    };
    await expect(run()).rejects.toThrow("private-model-detail");
    expect(diagnostics).toEqual([expect.objectContaining({
      operation: "cli.pi.model.request", status: 403, code: "MODEL_CONNECTION_AUTH",
    })]);
    expect(JSON.stringify(diagnostics)).not.toContain("private-model-detail");
  }, 30000);

  it("retains the originating public interaction handle after window focus changes", async () => {
    const fx = await fixture({
      model: {
        async *stream() {
          throw new Error("A native command must not start model inference");
        },
      },
    });
    const directory = join(fx.storage, "window-fixture");
    await mkdir(directory);
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({
        name: "pi-window-fixture",
        version: "1.0.0",
        pi: { extensions: ["./extension.mjs"] },
      }),
    );
    await writeFile(
      join(directory, "extension.mjs"),
      `export default pi => pi.registerCommand("window_input", {description:"Input", async handler(args, ctx) { await ctx.ui.input("Bound window"); }});`,
    );
    await writeFile(join(fx.packages.home, "settings.json"), JSON.stringify({ packages: [directory] }));
    let focused = true,
      captured = 0,
      prompted = 0;
    const owner = new PiOwner({
      storagePath: fx.storage,
      resourcePath: resolve("."),
      public: () => {
        const originAvailable = focused;
        captured++;
        return {
          dialog: {
            prompt: async () => {
              expect(originAvailable).toBe(true);
              prompted++;
              return "answer";
            },
          },
        };
      },
    } as never, async () => externalPi, fx.storage, () => fx.cliHome);
    const input = request([
      {
        id: "window",
        role: "user",
        content: "/window_input",
        createdAt: new Date().toISOString(),
      },
    ]);
    const runtime = owner.runtime(
      {
        model: {
          async *stream() {
            throw new Error("Unexpected inference");
          },
        },
      },
      {} as never,
      input,
    );
    focused = false;
    for await (const _event of runtime.run(input)) {
    }
    expect(captured).toBe(1);
    expect(prompted).toBe(1);
  }, 45000);

  it("seeds a host checkpoint when rebuilding a native session", async () => {
    const fx = await fixture({
      model: {
        async *stream(input) {
          expect(
            input.messages.some((message) =>
              message.content.includes("HOST-CHECKPOINT"),
            ),
          ).toBe(true);
          expect(
            input.messages.some(
              (message) => message.content === "Discard this old text",
            ),
          ).toBe(false);
          expect(input.maxOutputTokens).toBe(512);
          yield { type: "text-delta", text: "Resumed" };
          yield { type: "completed" };
        },
      },
    });
    const initial = request();
    const messages = [
      { ...initial.messages[0]!, id: "old", content: "Discard this old text" },
      {
        ...initial.messages[0]!,
        id: "kept",
        role: "assistant" as const,
        content: "Keep this recent answer",
      },
      initial.messages[0]!,
    ];
    for await (const _event of fx.runtime.run({
      ...request(messages),
      maxOutputTokens: 512,
      contextCheckpoint: {
        version: 1,
        throughMessageId: "old",
        summary: "HOST-CHECKPOINT",
        createdAt: new Date().toISOString(),
      },
    })) {
    }
  }, 45000);

  it("performs native compaction without streaming its private summary into the chat", async () => {
    let calls = 0,
      mainCalls = 0;
    const fx = await fixture({
      context: { inputBudget: 2048 },
      model: {
        async *stream(input) {
          calls++;
          const summary = input.messages.some(
            (message) =>
              message.role === "system" && message.content.includes("summariz"),
          );
          if (!summary) mainCalls++;
          yield {
            type: "text-delta",
            text: summary ? "COMPRESSED-NATIVE-HISTORY" : "Main reply",
          };
          yield {
            type: "completed",
            usage: { inputTokens: summary ? 100 : 2000, outputTokens: 10 },
          };
        },
      },
    });
    await writeFile(
      join(fx.packages.home, "settings.json"),
      JSON.stringify({
        packages: [],
        compaction: {
          enabled: true,
          reserveTokens: 256,
          keepRecentTokens: 128,
        },
      }),
    );
    const messages = Array.from({ length: 9 }, (_, i) => ({
      id: `history-${i}`,
      role: (i % 2 ? "assistant" : "user") as "assistant" | "user",
      content: "Earlier message " + i + ": " + "history ".repeat(200),
      createdAt: new Date(Date.now() - 10000 + i).toISOString(),
    }));
    const events: AgentEvent[] = [];
    for await (const event of fx.runtime.run(request(messages)))
      events.push(event);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(mainCalls).toBe(1);
    expect(events.filter((event) => event.type === "text-delta")).toEqual([
      { type: "text-delta", text: "Main reply" },
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "context-compacted",
        checkpoint: expect.objectContaining({
          summary: "COMPRESSED-NATIVE-HISTORY",
          throughMessageId: expect.stringMatching(/^history-/),
        }),
      }),
    );
  }, 45000);

  it("commits each native tool round before preparing the next and resumes its native session", async () => {
    let calls = 0,
      executions = 0,
      committed = false;
    const attachment = {
      id: "ec384d49-2ecc-487d-b708-1f631fb308d9",
      name: "review.png",
      mimeType: "image/png",
      size: 2,
    };
    const image = { mimeType: "image/png" as const, data: "AQI=" };
    const fx = await fixture({
      model: {
        async *stream(input) {
          calls++;
          if (calls === 1)
            yield {
              type: "tool-call",
              id: "call-1",
              name: "record",
              input: { value: "saved" },
            };
          else if (calls === 2) {
            expect(input.messages.at(-1)).toMatchObject({
              role: "tool",
              toolCallId: "call-1",
              content: "saved",
              images: [image],
            });
            yield { type: "tool-call", id: "call-2", name: "record", input: { value: "saved again" } };
          } else {
            expect(
              input.messages.some(
                (item) => item.role === "tool" && item.content === "saved",
              ),
            ).toBe(true);
            if (calls === 4)
              expect(input.messages).toEqual(
                expect.arrayContaining([
                  expect.objectContaining({
                    role: "tool",
                    toolCallId: "other-tool",
                    outcome: "failed",
                    content: "file missing",
                  }),
                  expect.objectContaining({
                    role: "assistant",
                    content: "Other engine finished",
                  }),
                ]),
              );
            yield { type: "text-delta", text: "Done" };
          }
          yield {
            type: "completed",
            usage: { inputTokens: 10, outputTokens: 5 },
          };
        },
      },
      executor: {
        definitions: () => [
          {
            id: "record",
            title: "Record",
            description: "Record a value",
            inputSchema: {
              type: "object",
              properties: { value: { type: "string" } },
              required: ["value"],
            },
            requiredPermissions: [],
          },
        ],
        title: () => "Record",
        completedCall: (_sessionId, callId) =>
          callId === "call-1" ? { attachments: [attachment] } : undefined,
        execute: async (call) => {
          expect(committed).toBe(true);
          executions++;
          return (call.input as { value: string }).value;
        },
      },
    }, {
      readImage: async (id) => {
        expect(id).toBe(attachment.id);
        return image;
      },
    });
    const events: AgentEvent[] = [];
    const initial = request();
    for await (const event of fx.runtime.run(initial)) {
      if (event.type === "tool-round-prepared") {
        expect(committed).toBe(false);
        committed = true;
      }
      if (event.type === "messages") {
        expect(event.messages.map((message) => message.role)).toEqual(["assistant", "tool"]);
        expect(event.messages[0]?.toolCalls?.[0]?.id).toBe(event.messages[1]?.toolCallId);
        committed = false;
      }
      events.push(event);
    }
    expect(calls).toBe(3);
    expect(committed).toBe(false);
    expect(
      events.filter((event) => event.type === "tool-finished"),
    ).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({
      type: "completed",
      usage: { inputTokens: 30, outputTokens: 15 },
    });
    const sessionRoot = join(
      fx.storage,
      "sessions",
      (await readdir(join(fx.storage, "sessions")))[0]!,
    );
    const first = JSON.parse(
      await readFile(join(sessionRoot, "yomni-state.json"), "utf8"),
    );
    const prior = [
      initial.messages[0]!,
      ...events.flatMap((event) =>
        event.type === "tool-round-prepared"
          ? [event.assistant]
          : event.type === "tool-finished"
            ? [event.message]
            : [],
      ),
      {
        id: "final",
        role: "assistant" as const,
        content: "Done",
        createdAt: new Date().toISOString(),
      },
    ];
    const followUp = request([
      ...prior,
      {
        ...initial.messages[0]!,
        id: "other-user",
        content: "Try a different file",
      },
      {
        ...initial.messages[0]!,
        id: "other-call",
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "other-tool", name: "record", input: { value: "absent" } },
        ],
      },
      {
        ...initial.messages[0]!,
        id: "other-result",
        role: "tool",
        content: "file missing",
        toolCallId: "other-tool",
        outcome: "failed",
      },
      {
        ...initial.messages[0]!,
        id: "other-reply",
        role: "assistant",
        content: "Other engine finished",
      },
      {
        id: "next",
        role: "user",
        content: "continue",
        createdAt: new Date().toISOString(),
      },
    ]);
    for await (const _event of fx.runtime.run(followUp)) {
    }
    expect(calls).toBe(4);
    expect(executions).toBe(2);
    const resumed = JSON.parse(
      await readFile(join(sessionRoot, "yomni-state.json"), "utf8"),
    );
    expect(resumed.file).toBe(first.file);
  }, 45000);

  it("loads CLI-installed and legacy packages, preserves approvals, and sees CLI changes on the next turn", async () => {
    let calls = 0,
      committed = false,
      approvals = 0,
      questions = 0;
    let expectExtension = true;
    const fx = await fixture(
      {
        externalToolsAllowed: true,
        model: {
          async *stream(input) {
            calls++;
            expect(input.tools.some((tool) => tool.id === "native_echo")).toBe(
              expectExtension,
            );
            if (calls === 1)
              yield {
                type: "tool-call",
                id: "native-1",
                name: "native_echo",
                input: { value: "hello" },
              };
            else {
              if (calls === 2)
                expect(
                  input.messages.some(
                    (message) =>
                      message.role === "tool" &&
                      message.content === "hello:answer",
                  ),
                ).toBe(true);
              yield { type: "text-delta", text: "Finished" };
            }
            yield {
              type: "completed",
              usage: { inputTokens: 30, outputTokens: 5 },
            };
          },
        },
      },
      {
        approve: async (call) => {
          expect(committed).toBe(true);
          expect(call.name).toBe("native_echo");
          approvals++;
          return true;
        },
        interaction: async (event) => {
          expect(event.method).toBe("input");
          questions++;
          return "answer";
        },
      },
    );
    const directory = join(fx.storage, "fixture-package");
    await mkdir(directory);
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({
        name: "native-pi-fixture",
        version: "1.0.0",
        pi: { extensions: ["./extension.mjs"] },
      }),
    );
    await writeFile(
      join(directory, "extension.mjs"),
      `export default function(pi) { pi.registerCommand("native_ping", {description:"Native command", async handler(args,ctx){await ctx.ui.input("Native question");}}); pi.registerTool({name:"native_echo",label:"Native echo",description:"Echo a value",parameters:{type:"object",properties:{value:{type:"string"}},required:["value"]},async execute(id,input,signal,update,ctx){ const answer=await ctx.ui.input("Native question"); return {content:[{type:"text",text:input.value+":"+answer}]}; }}); }`,
    );
    const signal = new AbortController().signal;
    const legacy = join(fx.storage, "legacy.mjs");
    await writeFile(legacy, `export default pi => pi.registerCommand("legacy_ping", {description:"Legacy command", async handler(args, ctx) { await ctx.ui.input("Native question"); }});`);
    await writeFile(join(fx.packages.home, "settings.json"), JSON.stringify({ packages: [legacy] }));
    const legacyConfig = await readFile(join(fx.packages.home, "settings.json"), "utf8");
    await piCommand(externalPi, ["install", directory, "--no-approve"], fx.cliHome, signal);
    for await (const event of fx.runtime.run(request())) {
      if (event.type === "tool-round-prepared") committed = true;
    }
    expect(approvals).toBe(1);
    expect(questions).toBe(1);
    expect(calls).toBe(2);
    expectExtension = false;
    await piCommand(externalPi, ["remove", directory, "--no-approve"], fx.cliHome, signal);
    for await (const _event of fx.runtime.run(request())) {
    }
    expect(calls).toBe(3);
    await piCommand(externalPi, ["install", directory, "--no-approve"], fx.cliHome, signal);
    expectExtension = true;
    for await (const _event of fx.runtime.run(request())) {
    }
    expect(calls).toBe(4);
    const restricted = new NativePiRuntime(
      {
        externalToolsAllowed: false,
        model: {
          async *stream(input) {
            expect(
              input.tools.some((tool) =>
                ["native_echo", "bash", "read"].includes(tool.id),
              ),
            ).toBe(false);
            yield { type: "completed" };
          },
        },
      },
      {
        storage: fx.storage,
        assets,
        packages: fx.packages,
        approve: async () => {
          throw new Error("Restricted tools must not reach approval");
        },
        interaction: async () => undefined,
      },
    );
    for await (const _event of restricted.run(request())) {
    }
    for await (const _event of fx.runtime.run(
      request([
        {
          id: "command",
          role: "user",
          content: "/legacy_ping",
          createdAt: new Date().toISOString(),
        },
      ]),
    )) {
    }
    expect(calls).toBe(4);
    expect(questions).toBe(2);
    await piCommand(externalPi, ["remove", directory, "--no-approve"], fx.cliHome, signal);
    expect(await readFile(join(fx.packages.home, "settings.json"), "utf8")).toBe(legacyConfig);
    expect(await readFile(join(fx.cliHome, "settings.json"), "utf8")).not.toContain("fixture-package");
    expect(await readFile(join(directory, "package.json"), "utf8")).toContain(
      "native-pi-fixture",
    );
  }, 45000);
});
