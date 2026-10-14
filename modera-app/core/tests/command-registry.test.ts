import { describe, expect, it, vi } from "vitest";
import { CommandRegistry } from "../packages/plugin-host/src/command-registry";

describe("plugin command registry", () => {
  it("validates account menu metadata and revokes the entry with its plugin", async () => {
    let enabled = true;
    const registry = new CommandRegistry(() => enabled);
    const execute = vi.fn();
    const metadata = {
      title: "Show pet",
      locales: { "zh-CN": { title: "显示宠物" } },
    };
    const dispose = registry.register(
      "pets",
      [{ id: "pets.show", title: "Show pet", accountMenu: metadata, execute }],
      new AbortController().signal,
    );
    expect(registry.list("independent")[0]?.accountMenu).toEqual(metadata);
    const copy = registry.list("independent")[0]!.accountMenu!
      .locales as Record<string, { title: string }>;
    copy["zh-CN"]!.title = "mutated";
    expect(
      registry.list("independent")[0]?.accountMenu?.locales?.["zh-CN"]?.title,
    ).toBe("显示宠物");
    enabled = false;
    expect(registry.list("independent")).toEqual([]);
    await expect(
      registry.execute("pets.show", "independent", ""),
    ).rejects.toThrow();
    enabled = true;
    dispose();
    expect(registry.list("independent")).toEqual([]);
    expect(() =>
      registry.register(
        "pets",
        [{ id: "pets.bad", title: "Bad", accountMenu: { title: "" }, execute }],
        new AbortController().signal,
      ),
    ).toThrow();
  });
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
