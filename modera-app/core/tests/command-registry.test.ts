import { describe, expect, it, vi } from "vitest";
import { CommandRegistry } from "../packages/plugin-host/src/command-registry";

describe("plugin command registry", () => {
  it("lists only available commands and removes them on disposal", async () => {
    const execute = vi.fn();
    const registry = new CommandRegistry(
      (owner, projectId) => owner === "demo" && projectId === "enabled",
    );
    const dispose = registry.register(
      "demo",
      [{ id: "demo.open", title: "Open", keywords: ["launch"], execute }],
      new AbortController().signal,
    );
    expect(registry.list("disabled")).toEqual([]);
    expect(registry.list("enabled")).toMatchObject([
      { id: "demo.open", owner: "demo" },
    ]);
    await registry.execute("demo.open", "enabled", "");
    expect(execute).toHaveBeenCalledTimes(1);
    await expect(registry.execute("demo.open", "disabled", "")).rejects.toThrow(
      "Command unavailable",
    );
    dispose();
    expect(registry.list("enabled")).toEqual([]);
  });

  it("rejects commands outside their owner namespace", () => {
    const registry = new CommandRegistry(() => true);
    expect(() =>
      registry.register(
        "demo",
        [{ id: "other.open", title: "Open", execute() {} }],
        new AbortController().signal,
      ),
    ).toThrow("Invalid plugin command");
  });
});
