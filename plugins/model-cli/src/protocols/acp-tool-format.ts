import { fileURLToPath } from "node:url";

interface TextBlock {
  type?: string;
  content?: { type?: string; text?: string };
  path?: string;
  newText?: string;
}

export interface AcpToolFormat {
  normalize?(update: Record<string, any>): Record<string, any>;
  diffPath?(path: string): string;
  result?(status: unknown, rawOutput: unknown, blocks: TextBlock[]): {
    blocks: TextBlock[];
    exitCode?: number;
  };
}

export const kiroToolFormat: AcpToolFormat = {
  diffPath(path) {
    if (!path.startsWith("file:")) return path;
    try {
      return fileURLToPath(path);
    } catch {
      return path;
    }
  },
};

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

// Keep explicit shared values (including zero) and avoid echoing text already in content.
export const commandResult: NonNullable<AcpToolFormat["result"]> = (status, raw, blocks) => {
  if (status !== "completed" && status !== "failed") return { blocks };
  const result = fields(raw);
  const metadata = fields(result.metadata);
  const code = result.exitCode ?? result.exit_code ?? metadata.exit;
  const shared = [result.stdout, result.stderr, result.output_for_prompt];
  const output = shared.some((value) => typeof value === "string")
    ? shared
    : [typeof result.output === "string" ? result.output : metadata.output];
  const text = output.filter((value): value is string => typeof value === "string" && !!value);
  const seen = new Set(blocks.map((block) => block.content?.text));
  const missing = seen.has(text.join("\n")) ? [] : [...new Set(text)].filter((line) => !seen.has(line));
  return {
    blocks: [...blocks, ...missing.map((line) => ({ type: "content", content: { type: "text", text: line } }))],
    ...(typeof code === "number" && Number.isSafeInteger(code) ? { exitCode: code } : {}),
  };
};

export const openCodeToolFormat: AcpToolFormat = { result: commandResult };

export const kimiToolFormat: AcpToolFormat = {
  result(status, raw, blocks) {
    // Kimi streams command arguments in text blocks before execution.
    if (status === "pending" || status === "in_progress") {
      return { blocks: blocks.filter((b) => b.type !== "content" || b.content?.type !== "text") };
    }
    if (typeof raw !== "string" || (status !== "completed" && status !== "failed")) {
      return { blocks };
    }
    const failure = status === "failed" &&
      /(?:^|\r?\n)Command failed with exit code: (-?\d+)\.$/.exec(raw);
    let exitCode: number | undefined;
    let output = raw;
    if (status === "completed" && raw === "Command executed successfully.") {
      exitCode = 0;
      output = "";
    } else if (failure && Number.isSafeInteger(Number(failure[1]))) {
      exitCode = Number(failure[1]);
      output = raw.slice(0, failure.index);
      if (output === "Process exited with code " + exitCode) output = "";
    } else if (blocks.length) {
      return { blocks };
    }
    const rest = blocks.filter((b) => b.content?.text !== raw && b.content?.text !== output);
    if (output) rest.unshift({ type: "content", content: { type: "text", text: output } });
    return { blocks: rest, ...(exitCode === undefined ? {} : { exitCode }) };
  },
};
