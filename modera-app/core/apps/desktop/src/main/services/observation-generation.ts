import { randomUUID } from "node:crypto";
import type {
  ModelAdapter,
  ModelRequest,
  ObservationGenerator,
} from "@modera/contracts";

/** Background observations generate text only; they must never execute tools. */
export function observationGenerator(
  adapter: ModelAdapter,
  scope: Pick<ModelRequest, "sessionId" | "runId" | "projectId">,
  sourceSignal: AbortSignal,
): ObservationGenerator {
  return async (instructions, taskSignal, onUsage) => {
    const signal = AbortSignal.any([sourceSignal, taskSignal]);
    let output = "";
    for await (const event of adapter.stream({
      ...scope,
      signal,
      tools: [],
      messages: [
        {
          id: randomUUID(),
          role: "user",
          content: instructions,
          createdAt: new Date().toISOString(),
        },
      ],
    })) {
      signal.throwIfAborted();
      if (event.type === "tool-call")
        throw new Error("Background generation cannot execute tools");
      if (event.type === "text-delta") output += event.text;
      if (event.type === "completed" && event.usage) onUsage?.(event.usage);
      if (output.length > 12_000)
        throw new Error("Background output budget exceeded");
    }
    return output;
  };
}
