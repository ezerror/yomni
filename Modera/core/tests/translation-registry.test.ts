import { describe, expect, it } from "vitest";
import { TranslationRegistry } from "@modera/plugin-host";

describe("TranslationRegistry", () => {
  it("registers and removes a plugin-owned namespace", () => {
    const registry = new TranslationRegistry();
    const unregister = registry.register("example.echo", {
      namespace: "example.echo.panel",
      resources: {
        "zh-CN": { title: "回声" },
        en: { title: "Echo" },
      },
    });

    expect(registry.list()).toHaveLength(1);
    unregister();
    expect(registry.list()).toEqual([]);
  });

  it("rejects namespaces owned by another plugin", () => {
    const registry = new TranslationRegistry();
    expect(() =>
      registry.register("example.echo", {
        namespace: "other.plugin",
        resources: { "zh-CN": { title: "错误" } },
      }),
    ).toThrow(/owned by plugin/);
  });

  it("rejects duplicate namespaces", () => {
    const registry = new TranslationRegistry();
    const contribution = {
      namespace: "example.echo",
      resources: { "zh-CN": { title: "回声" } },
    } as const;
    registry.register("example.echo", contribution);
    expect(() => registry.register("example.echo", contribution)).toThrow(
      /already registered/,
    );
  });
});
