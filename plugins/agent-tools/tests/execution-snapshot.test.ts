import { describe, expect, it } from "vitest";
import { executionSnapshot } from "../src/execution-snapshot";

describe("Execution metadata snapshots", () => {
  it("compares current metadata against a detached immutable snapshot", () => {
    const tool = {
      id: "read",
      title: "Read",
      description: "Read a file",
      inputSchema: { type: "object", properties: { path: { type: "string" } } },
      requiredPermissions: ["yomni.fs.read"],
    };
    const source = {
      id: "execution",
      definitions: [tool],
      catalog: [tool],
      owners: { read: "example.tools" },
    };
    const initial = executionSnapshot(undefined, source);
    expect(Object.isFrozen(tool)).toBe(false);
    expect(Object.isFrozen(initial.catalog[0]!.inputSchema)).toBe(true);
    expect(executionSnapshot(initial, structuredClone(source))).toBe(initial);
    tool.inputSchema.properties.path.type = "number";
    const changed = executionSnapshot(initial, source);
    expect(changed).not.toBe(initial);
    expect(changed.catalog[0]!.inputSchema).toHaveProperty(
      "properties.path.type",
      "number",
    );
    expect(initial.catalog[0]!.inputSchema).toHaveProperty(
      "properties.path.type",
      "string",
    );
  });
});
