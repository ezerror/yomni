import { describe, expect, it } from "vitest";
import { ToolArguments } from "../apps/desktop/src/main/model/tool-wire";

describe("tool input progress", () => {
  it("drains each fragment once and still parses only a complete call", () => {
    const calls = new ToolArguments();
    calls.add(0, "call", "filesystem_create", '{"path":"a.ts",');
    expect(calls.drainProgress()).toEqual([
      { id: "call", name: "filesystem_create", delta: '{"path":"a.ts",' },
    ]);
    expect(calls.drainProgress()).toEqual([]);
    calls.add(0, "", "", '"content":"x"}');
    expect(calls.drainProgress()).toEqual([
      { id: "call", name: "filesystem_create", delta: '"content":"x"}' },
    ]);
    expect(calls.finish()).toMatchObject([
      { id: "call", input: { path: "a.ts", content: "x" } },
    ]);
  });
});
