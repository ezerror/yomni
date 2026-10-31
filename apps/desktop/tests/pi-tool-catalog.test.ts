import Ajv from "ajv";
import { expect, it } from "vitest";
import { PiToolCatalog } from "../src/main/model/pi-tool-catalog";

const definitions = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `tool_${index}`,
    title: `Tool ${index}`,
    description: `Operation ${index}`,
    requiredPermissions: [],
    inputSchema: { type: "object", properties: { value: { type: "string" } } },
  }));

it("keeps catalogs at the limit unchanged", () => {
  const tools = definitions(128);
  const catalog = new PiToolCatalog(tools);
  expect(catalog.tools.map((tool) => tool.name)).toEqual(
    tools.map((tool) => tool.id),
  );
  expect(catalog.tools.at(-1)?.parameters).toEqual(tools.at(-1)?.inputSchema);
});

it("keeps local schema references valid inside the extra-tools choice without changing literal defaults", () => {
  const tools = definitions(129);
  const source = {
    type: "object",
    additionalProperties: false,
    required: ["value"],
    $defs: { value: { type: "string", minLength: 2 } },
    properties: {
      value: { $ref: "#/$defs/value" },
      literal: { type: "object", default: { $ref: "#/literal-data" } },
    },
  };
  tools[128] = { ...tools[128]!, inputSchema: source as never };
  const before = JSON.stringify(tools);
  const catalog = new PiToolCatalog(tools);
  const schema = catalog.tools.at(-1)!.parameters;
  const validate = new Ajv().compile(schema);
  expect(validate({ call: { tool: "tool_128", input: { value: "ok" } } })).toBe(
    true,
  );
  expect(validate({ call: { tool: "tool_128", input: { value: 3 } } })).toBe(
    false,
  );
  expect(validate({ call: { tool: "tool_128", input: { value: "x" } } })).toBe(
    false,
  );
  expect(JSON.stringify(schema)).toContain(
    '"default":{"$ref":"#/literal-data"}',
  );
  expect(JSON.stringify(tools)).toBe(before);
});

it("avoids router name collisions and rejects selections outside the declared overflow", () => {
  const tools = definitions(129);
  tools[0] = { ...tools[0]!, id: "pal_tool_dispatch" };
  const catalog = new PiToolCatalog(tools);
  expect(catalog.tools.at(-1)?.name).toBe("pal_tool_dispatch_1");
  const call = {
    type: "toolCall" as const,
    id: "call",
    name: "pal_tool_dispatch_1",
    arguments: { call: { tool: "tool_128", input: { value: "ok" } } },
  };
  expect(catalog.original(call)).toMatchObject({
    id: "call",
    name: "tool_128",
    arguments: { value: "ok" },
  });
  expect(() =>
    catalog.original({
      ...call,
      arguments: { call: { tool: "unavailable", input: {} } },
    }),
  ).toThrow("available tool");
  expect(() =>
    catalog.original({
      ...call,
      arguments: { call: { tool: "tool_128", input: [] } },
    }),
  ).toThrow("input object");
});
