import { expect, it } from "vitest";
import { ContextRegistry } from "../../../packages/agent-support-runtime/src/context-registry";
import { PromptSectionRegistry } from "../../../packages/agent-support-runtime/src/prompt-section-registry";
import { PromptDocumentRegistry } from "../../../packages/agent-support-runtime/src/prompt-document-registry";

it("returns more than 24 context snippets using the caller's actual requested budget", async () => {
  const registry = new ContextRegistry(() => true);
  registry.register("source", [
    {
      provide: async () =>
        Array.from({ length: 40 }, (_, i) => ({
          id: `snippet${i}`,
          text: "x".repeat(500),
        })),
    },
  ]);
  const result = await registry.collect({
    sessionId: "session",
    runId: "run",
    query: "",
    maxChars: 25000,
    signal: new AbortController().signal,
  });
  expect(result).toHaveLength(40);
  expect(result.map((item) => item.text).join("")).toHaveLength(20000);
});
it("keeps all declared guidance and full prompt edits beyond the old aggregate capacities", async () => {
  const registry = new PromptSectionRegistry(() => true);
  registry.register(
    "source",
    Array.from({ length: 40 }, (_, i) => ({
      id: `guidance${i}`,
      description: `Guidance ${i}`,
      mode: "static",
      text: "x".repeat(5000),
    })),
  );
  const sections = await registry.collect({
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
  });
  expect(sections).toHaveLength(40);
  expect(sections[39]?.text).toHaveLength(5000);
  const documents = new PromptDocumentRegistry(() => true);
  documents.registerPolicy("source", { id: "base", text: "x".repeat(40000) });
  const blocks = Array.from({ length: 100 }, (_, i) => ({
    owner: "source",
    id: `block${i}`,
    kind: "guidance" as const,
    text: "Original",
  }));
  documents.registerEditor("editor", {
    edits: async () =>
      blocks.map((block) => ({
        ...block,
        originalText: block.text,
        text: "y".repeat(1000),
      })),
  });
  const transformed = await documents.transform(blocks, {
    signal: new AbortController().signal,
  });
  expect(documents.policy("source")?.text).toHaveLength(40000);
  expect(transformed).toHaveLength(100);
  expect(transformed.map((block) => block.text).join("")).toHaveLength(100000);
});
