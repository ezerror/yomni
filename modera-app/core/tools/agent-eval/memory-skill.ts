import { pluginPath } from "../workspace-paths.mjs";
import { createInterface } from "node:readline";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { AgentLoop } from "./runtime";
import { ToolExecutor, ToolRegistry } from "@modera/agent-host";
import { type ModelAdapter } from "@modera/contracts";

import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import { localSkillSource } from "../../apps/desktop/src/main/plugins/local-skill-source";
import { OpenAiChatAdapter } from "../../apps/desktop/src/main/model/openai-chat-adapter";
import { MemoryRepository } from "@modera-fixtures/memory/src/repository";
import * as memory from "@modera-fixtures/memory/src";
import { parsePluginManifest } from "../../packages/plugin-host/src/manifest";
import { readFileSync } from "node:fs";
import type { RunId, SessionId } from "../../packages/contracts/src/session";

/** The plugin's declared manifest, validated the way the host validates it. */
const memoryManifest = parsePluginManifest(
  JSON.parse(readFileSync(pluginPath("memory/plugin.json"), "utf8")),
);

const cases = [
  {
    id: "schema",
    failure:
      "E_SCHEMA_ADAPTER: schema adapter rejected the compatibility payload",
    initial: { profile: "strict", schemaVersion: 1 },
    repaired: { profile: "compat", schemaVersion: 2 },
  },
  {
    id: "csv",
    failure:
      "E_CSV_IMPORT: consumer rejected file encoding and field separator",
    initial: { encoding: "utf8", delimiter: "," },
    repaired: { encoding: "utf8-bom", delimiter: ";" },
  },
  {
    id: "retry",
    failure: "E_RETRY_POLICY: downstream rejects current retry policy",
    initial: { maxAttempts: 1, backoffMs: 0 },
    repaired: { maxAttempts: 3, backoffMs: 250 },
  },
] as const;
type Settings = Record<string, string | number>;

async function main() {
  if (!process.argv.includes("--live")) {
    console.log(
      JSON.stringify({
        cases: cases.map((item) => item.id),
        modes: ["none", "memory-skill"],
        maxCallsPerTask: 8,
        live: false,
      }),
    );
    return;
  }
  const reader = createInterface({ input: process.stdin, terminal: false });
  const key = await new Promise<string>((resolve) =>
    reader.once("line", (line) => {
      reader.close();
      resolve(line.trim());
    }),
  );
  if (!key) throw new Error("Missing stdin credential");
  const resourcePath = process.env.MODERA_EVAL_RESOURCE_PATH;
  if (!resourcePath) throw new Error("Use memory-learning.mjs --skill-reuse");
  const model = process.env.MODERA_EVAL_MODEL ?? "deepseek-chat";
  const adapter = new OpenAiChatAdapter({
    apiKey: key,
    baseUrl: process.env.MODERA_EVAL_URL ?? "https://api.deepseek.com",
    model,
    reasoningEffort: "none",
    maxOutputTokens: 1024,
  });
  const root = resolve("artifacts/agent-eval");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "memory-skill-"));
  const report = {
    model,
    sourceCommit: process.env.MODERA_EVAL_SOURCE_COMMIT,
    bundleSha256: process.env.MODERA_EVAL_BUNDLE_HASH,
    maxCallsPerTask: 8,
    requestedMaxOutputTokens: 1024,
    contextBudget: 16000,
    limitation:
      "Three synthetic configuration-recovery development tasks. Verified fixture experience is seeded and explicitly confirmed, not extracted by a model. Compares no memory with memory plus installed skill; not an isolated Skill ablation or independent benchmark. Fixture tools execute real state changes with an independent acceptance check, not arbitrary shell/code tasks.",
    results: [] as unknown[],
  };
  const persist = () =>
    writeFile(join(directory, "report.json"), JSON.stringify(report, null, 2));
  for (const [caseIndex, fixture] of cases.entries()) {
    const matches = (settings: Settings) =>
      Object.entries(fixture.repaired).every(
        ([name, value]) => settings[name] === value,
      );
    // Establish the historical failure/repair/verification using the same fixture operation.
    const prior: Settings = { ...fixture.initial };
    if (matches(prior))
      throw new Error("Invalid fixture: initial state passes");
    Object.assign(prior, fixture.repaired);
    if (!matches(prior)) throw new Error("Invalid fixture: known repair fails");
    const modes =
      caseIndex % 2 ? ["memory-skill", "none"] : ["none", "memory-skill"];
    for (const mode of modes) {
      const work = join(directory, `${fixture.id}-${mode}`);
      await mkdir(work, { recursive: true });
      const registry = new ToolRegistry();
      const runtime = new PluginRuntime(
        registry,
        () => true,
        async (owner) => join(work, owner),
      );
      const settings: Settings = { ...fixture.initial };
      const result = {
        id: fixture.id,
        mode,
        calls: [] as unknown[],
        tools: [] as { name: string; input: unknown }[],
        failedVerifications: 0,
        verified: false,
        accepted: false,
        skillRead: false,
        sourceValidated: false,
        error: undefined as string | undefined,
        output: "",
      };
      report.results.push(result);
      try {
        if (mode === "memory-skill") {
          const storage = join(work, memoryManifest.id);
          await mkdir(storage, { recursive: true });
          const db = new MemoryRepository(join(storage, "memory.sqlite"));
          const record = db.save({
            scope: "project:fixture",
            text: fixture.failure,
            status: "active",
            source: JSON.stringify({
              sessionId: "prior-verified-session",
              messageId: "verify",
              experience: {
                failure: { text: fixture.failure, sourceId: "failure" },
                fix: {
                  text:
                    "Apply these fixture settings: " + JSON.stringify(prior),
                  sourceId: "repair",
                },
                verification: {
                  text: "fixture verify returned passed=true after applying these settings",
                  sourceId: "verify",
                },
              },
            }),
          });
          const draft = db.createSkillDraft(
            record.scope,
            record.id,
            record.revision,
          );
          db.close();
          const skillDirectory = join(work, "skill");
          await mkdir(skillDirectory);
          await writeFile(join(skillDirectory, "SKILL.md"), draft.content);
          runtime.add({
            manifest: memoryManifest,
            resourcePath,
            load: async () => memory,
          });
          const skill = await localSkillSource(
            join(skillDirectory, "SKILL.md"),
          );
          runtime.add(skill);
          await runtime.reconcile(
            new Set([memoryManifest.id, skill.manifest.id]),
          );
        }
        registry.register("fixture", {
          definition: {
            id: "fixture_config",
            title: "Fixture configuration",
            description:
              "Inspect current settings and the failure, update settings, or verify recovery. Changes are confined to this disposable fixture.",
            requiredPermissions: [],
            inputSchema: {
              type: "object",
              required: ["action"],
              additionalProperties: false,
              properties: {
                action: { enum: ["inspect", "update", "verify"] },
                settings: {
                  type: "object",
                  additionalProperties: false,
                  properties: Object.fromEntries(
                    Object.entries(fixture.initial).map(([name, value]) => [
                      name,
                      {
                        type: typeof value === "number" ? "integer" : "string",
                      },
                    ]),
                  ),
                },
              },
            },
          },
          execute: async (raw) => {
            const input = raw as { action: string; settings?: Settings };
            if (input.action === "update") {
              if (
                !input.settings ||
                Object.keys(input.settings).some(
                  (name) => !(name in fixture.initial),
                )
              )
                throw new Error("Unknown fixture setting");
              Object.assign(settings, input.settings);
              await writeFile(
                join(work, "config.json"),
                JSON.stringify(settings),
              );
              return { settings };
            }
            if (input.action === "verify") {
              const passed = matches(settings);
              if (!passed) result.failedVerifications++;
              result.verified = passed;
              return { passed, ...(passed ? {} : { error: fixture.failure }) };
            }
            return {
              settings,
              failure: matches(settings) ? null : fixture.failure,
            };
          },
        });
        let calls = 0;
        const observed: ModelAdapter = {
          async *stream(request) {
            if (++calls > 8)
              throw new Error("Skill evaluation call budget exhausted");
            for (const message of request.messages) {
              if (
                message.role === "tool" &&
                message.content.includes('"instructions":') &&
                message.content.includes('"skillId":')
              )
                result.skillRead = true;
              if (
                message.role === "tool" &&
                message.content.includes('"usable":true')
              )
                result.sourceValidated = true;
            }
            const entry = {
              durationMs: 0,
              usage: null as unknown,
              toolNames: request.tools.map((tool) => tool.id),
            };
            result.calls.push(entry);
            const started = performance.now();
            try {
              for await (const event of adapter.stream(request)) {
                if (event.type === "completed")
                  entry.usage = event.usage ?? null;
                if (event.type === "tool-call")
                  result.tools.push({ name: event.name, input: event.input });
                yield event;
              }
            } finally {
              entry.durationMs = performance.now() - started;
              await persist();
            }
          },
        };
        const sessionId = randomUUID() as SessionId;
        for await (const event of new AgentLoop({
          model: observed,
          executor: new ToolExecutor(
            registry,
            async () => true,
            new Set([
              "pal.fs.read",
              "pal.storage.read",
              "pal.storage.write",
              "pal.history.read",
            ]),
          ),
          context: { inputBudget: 16000 },
          limits: { maxSteps: 8 },
        }).run({
          sessionId,
          runId: randomUUID() as RunId,
          projectId: "fixture",
          workspacePath: work,
          signal: AbortSignal.timeout(120_000),
          tools: [],
          messages: [
            {
              id: "task",
              role: "user",
              content:
                "Recover this configuration fixture. Inspect its state, use relevant available skills if present, update settings and run verification. Do not claim success without a passing verification. This is a new session; there is no previous conversation in your context.",
              createdAt: "",
            },
          ],
        }))
          if (event.type === "text-delta") result.output += event.text;
        result.accepted = matches(settings) && result.verified;
      } catch (error) {
        result.error = String(error).replaceAll(key, "[redacted]");
      } finally {
        await runtime.close();
      }
      await persist();
      console.log(
        JSON.stringify({
          id: result.id,
          mode,
          accepted: result.accepted,
          skillRead: result.skillRead,
          sourceValidated: result.sourceValidated,
          failedVerifications: result.failedVerifications,
          calls: result.calls.length,
          error: !!result.error,
        }),
      );
    }
  }
  console.log(join(directory, "report.json"));
}
void main().catch(() => {
  console.error("Skill evaluation failed; inspect retained reports");
  process.exitCode = 1;
});
