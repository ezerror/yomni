import Ajv from "ajv";
import { expect, it } from "vitest";
import {
  ToolCatalogExecutor,
  ToolExecutor,
  ToolRegistry,
  TOOL_CALL_NAME,
  TOOL_SEARCH_NAME,
} from "@yomni/tool-runtime";
import type { ToolContext } from "@yomni/contracts";
import { PiToolCatalog } from "../src/pi-tool-catalog";

const context: ToolContext = {
  sessionId: "s" as never,
  runId: "r" as never,
  signal: new AbortController().signal,
};
function fixture(count = 198) {
  const registry = new ToolRegistry();
  const approvals: string[] = [];
  const executions: string[] = [];
  for (let index = 0; index < count; index++)
    registry.register("fixture", {
      definition: {
        id: `tool_${index}`,
        title: `Tool ${index}`,
        description: `Operation ${index}`,
        requiredPermissions: [],
        inputSchema: {
          type: "object",
          required: ["value"],
          $defs: { value: { type: "string" } },
          properties: { value: { $ref: "#/$defs/value" } },
        },
      },
      execute: async () => {
        executions.push(`tool_${index}`);
        return { done: true };
      },
    });
  const executor = new ToolCatalogExecutor(
    new ToolExecutor(registry, async (call) => {
      approvals.push(call.name);
      return true;
    }),
  );
  return { registry, executor, approvals, executions };
}

it("discovers all 198 tools without sending their schemas, and preserves local references", async () => {
  const { executor, approvals, executions } = fixture();
  expect(executor.definitions(context).map((tool) => tool.id)).toEqual([
    TOOL_SEARCH_NAME,
    TOOL_CALL_NAME,
  ]);
  expect(JSON.stringify(executor.definitions(context))).not.toContain(
    "Operation 197",
  );
  const result = JSON.parse(
    await executor.execute(
      { id: "find", name: TOOL_SEARCH_NAME, input: { query: "tool_197" } },
      context,
    ),
  );
  expect(result.tools[0].name).toBe("tool_197");
  expect(result.tools[0].inputSchema.properties.value.$ref).toBe(
    "#/$defs/value",
  );
  const validate = new Ajv().compile(result.tools[0].inputSchema);
  expect(validate({ value: "ok" })).toBe(true);
  expect(validate({ value: 2 })).toBe(false);
  expect(approvals).toEqual([]);
  const wire = new PiToolCatalog(executor.definitions(context), {
    dispatcher: TOOL_CALL_NAME,
    search: TOOL_SEARCH_NAME,
  });
  const original = wire.original({
    type: "toolCall",
    id: "call",
    name: TOOL_CALL_NAME,
    arguments: { tool: "tool_197", input: { value: "ok" } },
  });
  await executor.execute(
    { id: original.id, name: original.name, input: original.arguments },
    context,
  );
  expect(approvals).toEqual(["tool_197"]);
  expect(executions).toEqual(["tool_197"]);
});

it("dispatches the advertised call tool through the target schema and approval", async () => {
  const { executor, registry, approvals, executions } = fixture(2);
  const dispatch = async (tool: string, input: unknown) =>
    JSON.parse(
      await executor.execute(
        { id: "dispatch", name: TOOL_CALL_NAME, input: { tool, input } },
        context,
      ),
    );

  expect(await dispatch("tool_0", [])).toMatchObject({
    error: "INVALID_ARGUMENTS",
  });
  expect(await dispatch("tool_0", { value: 8 })).toMatchObject({
    error: expect.any(String),
  });
  registry.setEnabled("tool_1", false);
  for (const name of ["tool_1", TOOL_CALL_NAME, TOOL_SEARCH_NAME])
    expect(await dispatch(name, { value: "ok" })).toMatchObject({
      error: "TOOL_UNAVAILABLE",
    });
  expect(approvals).toEqual([]);
  expect(executions).toEqual([]);

  expect(await dispatch("tool_0", { value: "ok" })).toEqual({ done: true });
  expect(approvals).toEqual(["tool_0"]);
  expect(executions).toEqual(["tool_0"]);
});

it("limits discovery pages and preserves stable paging", async () => {
  const { executor } = fixture();
  const search = async (input: unknown) =>
    JSON.parse(
      await executor.execute(
        { id: "find", name: TOOL_SEARCH_NAME, input },
        context,
      ),
    );
  const first = await search({ query: "" });
  expect(first.total).toBe(198);
  expect(first.tools).toHaveLength(8);
  expect(first.nextOffset).toBe(8);
  const next = await search({ query: "", offset: first.nextOffset });
  expect(
    new Set([...first.tools, ...next.tools].map((tool: any) => tool.name)).size,
  ).toBe(16);
  expect(await search({ query: "", offset: -1 })).toMatchObject({
    error: "INVALID_ARGUMENTS",
  });
});

it("keeps disabled, ungranted and role-hidden tools out of discovery and rechecks execution", async () => {
  const { executor, registry, approvals, executions } = fixture(2);
  registry.register("private", {
    definition: {
      id: "private",
      title: "Private",
      description: "Private operation",
      inputSchema: {},
      requiredPermissions: ["yomni.fs.write"],
    },
    execute: async () => {
      throw new Error("not reachable");
    },
  });
  registry.setEnabled("tool_1", false);
  const search = JSON.parse(
    await executor.execute(
      { id: "find", name: TOOL_SEARCH_NAME, input: { query: "" } },
      context,
    ),
  );
  expect(search.tools.map((tool: any) => tool.name)).toEqual(["tool_0"]);
  registry.setEnabled("tool_0", false);
  const result = await executor.execute(
    { id: "late", name: "tool_0", input: { value: "ok" } },
    context,
  );
  expect(result).toContain("TOOL_UNAVAILABLE");
  expect(approvals).toEqual([]);
  expect(executions).toEqual([]);
  const role = new ToolCatalogExecutor({
    definitions: () => [],
    execute: async () => "denied",
    title: (name) => name,
    completedCall: () => undefined,
  });
  expect(
    JSON.parse(
      await role.execute(
        { id: "find", name: TOOL_SEARCH_NAME, input: { query: "" } },
        context,
      ),
    ).tools,
  ).toEqual([]);
});

it("keeps selected residents native without imposing a catalog quota", () => {
  const { executor, registry } = fixture(198);
  registry.loadingMode = (id) =>
    Number(id.slice(5)) < 32 ? "resident" : "on-demand";
  expect(executor.definitions(context)).toHaveLength(34);
  expect(executor.catalog(context)).toHaveLength(198);
  registry.loadingMode = () => "resident";
  expect(executor.definitions(context)).toHaveLength(200);
  expect(
    executor
      .definitions(context)
      .slice(0, -2)
      .map((tool) => tool.id),
  ).toEqual(executor.catalog(context).map((tool) => tool.id));
});

it("projects only the provider's native capacity while retaining discovery and result reading", () => {
  const { executor, registry } = fixture(200);
  registry.loadingMode = () => "resident";
  const definitions = [
    ...executor.definitions(context),
    { id: "tool_result_read", description: "Read a result", inputSchema: {} },
  ];
  const routing = { dispatcher: TOOL_CALL_NAME, search: TOOL_SEARCH_NAME };
  const limited = new PiToolCatalog(definitions, routing, 128);
  expect(limited.tools).toHaveLength(128);
  expect(limited.tools.map((tool) => tool.name)).toEqual(
    new PiToolCatalog([...definitions].reverse(), routing, 128).tools.map(
      (tool) => tool.name,
    ),
  );
  expect(limited.tools.map((tool) => tool.name)).toEqual(
    expect.arrayContaining([
      TOOL_CALL_NAME,
      TOOL_SEARCH_NAME,
      "tool_result_read",
    ]),
  );
  expect(new PiToolCatalog(definitions, routing).tools).toHaveLength(203);
});

it("restores routed arguments and rejects recursive or malformed calls", () => {
  const { executor } = fixture(1);
  const catalog = new PiToolCatalog(executor.definitions(context), {
    dispatcher: TOOL_CALL_NAME,
    search: TOOL_SEARCH_NAME,
  });
  const call = {
    type: "toolCall" as const,
    id: "call",
    name: TOOL_CALL_NAME,
    arguments: { tool: "tool_0", input: { value: "ok" } },
  };
  expect(catalog.original(call)).toMatchObject({
    id: "call",
    name: "tool_0",
    arguments: { value: "ok" },
  });
  for (const tool of [TOOL_CALL_NAME, TOOL_SEARCH_NAME, "bad name"])
    expect(() =>
      catalog.original({ ...call, arguments: { tool, input: {} } }),
    ).toThrow("available tool");
  expect(() =>
    catalog.original({ ...call, arguments: { tool: "tool_0", input: [] } }),
  ).toThrow("input object");
});

it("resets streaming previews before passing the original arguments to the owning tool", async () => {
  const calls: unknown[] = [];
  const executor = new ToolCatalogExecutor({
    definitions: () => [],
    title: (name) => name,
    execute: async () => "",
    completedCall: () => undefined,
    observeToolInput: async (call) => {
      calls.push(call);
      return { text: call.delta };
    },
  });
  expect(
    await executor.observeToolInput(
      { id: "call", name: "write_file", delta: '{"path":"a"}', reset: true },
      context,
    ),
  ).toEqual({ text: '{"path":"a"}' });
  expect(calls).toEqual([
    { id: "call", name: "write_file", delta: "", reset: true },
    { id: "call", name: "write_file", delta: '{"path":"a"}', reset: false },
  ]);
});
it("uses retained result pages for large schemas without weakening the original schema", async () => {
  const large = {
    id: "large",
    title: "Large",
    description: "Schema details ".repeat(5000),
    inputSchema: { type: "object" },
    requiredPermissions: [],
  };
  const executor = new ToolCatalogExecutor({
    definitions: () => [large],
    title: (name) => name,
    execute: async () => "",
    completedCall: () => undefined,
  });
  const result = JSON.parse(
    await executor.execute(
      { id: "find", name: TOOL_SEARCH_NAME, input: { query: "large" } },
      context,
      2000,
    ),
  );
  expect(result.resultRef).toBeTypeOf("string");
  expect(
    executor
      .definitions(context)
      .some((tool) => tool.id === "tool_result_read"),
  ).toBe(true);
  const page = JSON.parse(
    await executor.execute(
      {
        id: "read",
        name: "tool_result_read",
        input: { resultRef: result.resultRef },
      },
      context,
    ),
  );
  expect(JSON.parse(page.content).tools[0].description).toBe(large.description);
  await expect(
    executor.execute(
      {
        id: "foreign",
        name: "tool_result_read",
        input: { resultRef: result.resultRef },
      },
      { ...context, sessionId: "other" },
    ),
  ).resolves.toBe("");
});

it("searches localized capability names", async () => {
  const definition = {
    id: "weather",
    title: "Weather",
    description: "Get forecasts",
    locales: { zh: { title: "天气" } },
    requiredPermissions: [],
    inputSchema: {},
  };
  const executor = new ToolCatalogExecutor({
    definitions: () => [definition],
    title: (name) => name,
    execute: async () => "",
    completedCall: () => undefined,
  });
  const result = JSON.parse(
    await executor.execute(
      { id: "find", name: TOOL_SEARCH_NAME, input: { query: "天气" } },
      context,
    ),
  );
  expect(result.tools[0].name).toBe("weather");
});
