import { expect, it, vi } from "vitest";
import { ToolExecutor, ToolRegistry } from "@anypal/tool-runtime";

it("executes mixed schema dialects without weakening tuple or unevaluated-property validation", async () => {
  const registry = new ToolRegistry();
  const execute = vi.fn(async () => "executed");
  const schemas = {
    legacy: {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      required: ["values"],
      additionalProperties: false,
      properties: {
        values: {
          type: "array",
          items: [{ type: "integer" }, { type: "string" }],
          additionalItems: false,
        },
      },
    },
    modern: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      required: ["values"],
      unevaluatedProperties: false,
      properties: {
        values: {
          type: "array",
          prefixItems: [{ type: "integer" }, { type: "string" }],
          items: false,
        },
      },
    },
    previous: {
      $schema: "https://json-schema.org/draft/2019-09/schema",
      type: "object",
      required: ["values"],
      unevaluatedProperties: false,
      properties: {
        values: {
          type: "array",
          items: [{ type: "integer" }, { type: "string" }],
          additionalItems: false,
        },
      },
    },
  };
  for (const [id, inputSchema] of Object.entries(schemas))
    registry.register("schema-fixture", {
      definition: {
        id,
        title: id,
        description: id,
        requiredPermissions: [],
        inputSchema,
      },
      execute,
    });
  const executor = new ToolExecutor(registry, async () => true);
  const context = {
    sessionId: "schema-test",
    runId: "run",
    signal: new AbortController().signal,
  };
  let id = 0;
  // Repeat to exercise the per-contribution compilation cache as well.
  for (let round = 0; round < 2; round++) {
    for (const name of Object.keys(schemas)) {
      expect(
        JSON.parse(
          await executor.execute(
            { id: String(id++), name, input: { values: [1, "ok"] } },
            context,
          ),
        ),
      ).toBe("executed");
      for (const input of [
        {},
        { values: ["wrong", "ok"] },
        { values: [1, "ok", 3] },
        { values: [1, "ok"], extra: true },
      ])
        expect(
          await executor.execute({ id: String(id++), name, input }, context),
        ).toContain("INVALID_ARGUMENTS");
    }
  }
  expect(execute).toHaveBeenCalledTimes(6);
});
