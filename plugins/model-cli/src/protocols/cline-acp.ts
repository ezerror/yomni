import { z } from "zod";
import { commandResult, type AcpToolFormat } from "./acp-tool-format";

const batch = z
  .array(
    z.object({
      result: z.string(),
      error: z.string().optional(),
      success: z.boolean().optional(),
    }),
  )
  .min(1);
const commands = z.array(z.string()).min(1);

function readBatch(output: unknown) {
  try {
    const entries =
      typeof output === "string"
        ? output.split("\n").map((line) => JSON.parse(line))
        : Array.isArray(output)
          ? output
          : [output];
    return batch.safeParse(entries).data;
  } catch {
    return;
  }
}

export const clineToolFormat: AcpToolFormat = {
  result: commandResult,
  normalize(update) {
    const title =
      typeof update.title === "string"
        ? update.title.split(": ", 1)[0]
        : undefined;
    const lines = commands.safeParse(update.rawInput?.commands).data;
    const value = {
      ...update,
      ...(title && { title }),
      ...(lines && { rawInput: { command: lines.join("\n") } }),
    };
    const entries = readBatch(update.rawOutput);
    if (!entries) return value;
    const output: string[] = [];
    let exitCode: number | undefined;
    for (const entry of entries) {
      const header = /^\[Command exited with code (-?\d+)\](?:\n|$)/.exec(
        entry.result,
      );
      if (header && !exitCode) exitCode = Number(header[1]);
      const text = entry.result.slice(header?.[0].length ?? 0) || entry.error;
      if (text) output.push(text);
    }
    return {
      ...value,
      rawOutput: {
        stdout: output.join("\n"),
        ...(exitCode !== undefined && { exitCode }),
      },
      ...(update.status === "completed" &&
        entries.some((entry) => entry.success === false) && {
          status: "failed",
        }),
    };
  },
};
