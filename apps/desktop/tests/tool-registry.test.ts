import { describe, expect, it } from "vitest";
import type { ToolContribution } from "@anypal/contracts";
import { ToolRegistry } from "@anypal/tool-runtime";

const tool: ToolContribution = {
  definition: {
    id: "filesystem_readFile",
    title: "Read file",
    description: "Reads one workspace file",
    inputSchema: { type: "object" },
    requiredPermissions: ["pal.fs.read"],
  },
  async execute() {
    return "content";
  },
};

describe("ToolRegistry", () => {
  it("does not expose a tool without all permissions", () => {
    const registry = new ToolRegistry();
    registry.register("first-party.workspace", tool);
    expect(registry.listAvailable(new Set())).toEqual([]);
    expect(registry.listAvailable(new Set(["pal.fs.read"]))).toHaveLength(1);
  });

  it("rejects duplicate tool ids and supports clean removal", () => {
    const registry = new ToolRegistry();
    const unregister = registry.register("first-party.workspace", tool);
    expect(() => registry.register("other.plugin", tool)).toThrow(
      /already registered/,
    );
    unregister();
    expect(registry.listAvailable(new Set(["pal.fs.read"]))).toEqual([]);
  });
});
