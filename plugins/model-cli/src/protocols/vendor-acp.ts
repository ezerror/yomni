import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { AcpDialect } from "./acp-runtime";
import { commandResult, type AcpToolFormat } from "./acp-tool-format";
import { checkedAnswers, type NativeAnswers } from "./native-questions";

function home(key: string, fallback?: string) {
  const value = process.env[key]?.trim();
  return value && isAbsolute(value) ? value : fallback ? join(homedir(), fallback) : homedir();
}

export const copilotHome = () => home("COPILOT_HOME", ".copilot");
export const factoryHome = () => home("FACTORY_HOME_OVERRIDE");
export const qwenHome = () => home("QWEN_HOME", ".qwen");

const copilotOutput = z.object({
  content: z.string(),
  contents: z.array(z.object({ type: z.string(), exitCode: z.number().int().optional() })).optional(),
});
const qwenOutput = z.object({
  type: z.literal("shell_result"), output: z.string(), exitCode: z.number().int().nullable(),
  error: z.string().nullish(),
});

type Update = Record<string, any>;

// The CLI may render a second copy alongside its structured result.
// Retain unrelated text and non-text blocks, including file changes.
function normalized(update: Update, rawOutput: object, copy?: string) {
  const content = Array.isArray(update.content) ? update.content.filter(item =>
    item?.type !== "content" || item.content?.type !== "text" ||
      (copy !== undefined && item.content.text !== copy)) : update.content;
  return { ...update, rawOutput, content };
}

export const copilotToolFormat: AcpToolFormat = {
  result: commandResult,
  normalize(update) {
    const result = copilotOutput.safeParse(update.rawOutput).data;
    if (!result) return update;
    const exitCode = result.contents?.find(item => item.type === "shell_exit")?.exitCode;
    const stdout = exitCode === undefined ? result.content :
      result.content.replace(/\n?<shellId: [^>\n]+ completed with exit code -?\d+>\s*$/u, "");
    return normalized(update, { stdout, ...(exitCode !== undefined && { exitCode }) }, result.content);
  },
};

export const droidToolFormat: AcpToolFormat = {
  result: commandResult,
  normalize(update) {
    const output = update.rawOutput;
    if (typeof output !== "string" || (update.status !== "completed" && update.status !== "failed")) return update;
    const marker = /(?:^|\n)\[Process exited with code (-?\d+)\]$/u.exec(output);
    if (!marker) return update;
    let end = marker.index;
    while (end && output[end - 1] === "\n") end--;
    const text = output.slice(0, end).replace(/^Error: Command failed \(exit code: -?\d+\)(?:\n|$)/u, "");
    return normalized(update, {
      stdout: text === "Command completed successfully" ? "" : text, exitCode: Number(marker[1]),
    }, output);
  },
};

export const qwenToolFormat: AcpToolFormat = {
  result: commandResult,
  normalize(update) {
    const name = update._meta?.toolName;
    if (typeof name === "string" && name) update = { ...update, title: name };
    if (update._meta?.phase === "preparing") {
      const { rawInput: _placeholder, ...rest } = update;
      return rest;
    }
    const result = qwenOutput.safeParse(update.rawOutput).data;
    if (!result) return update;
    return normalized(update, { stdout: result.output, ...(result.error && { stderr: result.error }),
      ...(result.exitCode !== null && { exitCode: result.exitCode }) });
  },
};

const qwenQuestions = z.array(z.object({
  question: z.string().min(1), header: z.string().nullish(), multiSelect: z.boolean().nullish(),
  options: z.array(z.object({ label: z.string().min(1), description: z.string().nullish() })),
})).min(1);

export const qwenExtensions: NonNullable<AcpDialect["extensions"]> = {
  nativeRoot: qwenHome,
  permissionModes: { ask: "default", smart: "auto", full: "yolo" },
  settle(method) {
    if (method === "craft/drainMidTurnQueue") return { reply: { messages: [], hasQueuedPrompt: false } };
  },
  question(method, params) {
    if (method !== "session/request_permission") return;
    const meta = (params as Update | null)?.toolCall?._meta;
    if (meta?.qwenInteractionKind !== "user_question") return;
    // Once identified as a question, malformed input must never fall back to an approval.
    const questions = qwenQuestions.parse(meta.qwenQuestions).map((q, index) => ({
      id: String(index), question: q.question, multiSelect: q.multiSelect ?? false, freeTextQuestionId: String(index),
      ...(q.header && { header: q.header }),
      options: q.options.map((o, i) => ({ id: "o" + (i + 1), label: o.label,
        ...(o.description && { description: o.description }) })),
    }));
    return {
      body: { kind: "question", questions },
      reply(response: NativeAnswers | null) {
        if (!response) return { outcome: { outcome: "cancelled" } };
        const checked = checkedAnswers(questions, response);
        const answers = checked.map(({ indices, other }, i) => {
          const q = questions[i]!;
          const labels = indices.map(index => q.options[index]!.label);
          if (other) labels.push(other);
          return [q.id, labels.join(", ")];
        });
        return { outcome: { outcome: "selected", optionId: "proceed_once" }, answers: Object.fromEntries(answers) };
      },
    };
  },
};
