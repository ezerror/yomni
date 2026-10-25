import { describe, expect, it } from "vitest";
import {
  dumpComposition,
  requestedPlugins,
  resolveComposition,
  type CompositionDocument,
  type CompositionLayer,
} from "@anypal/plugin-host";

const layer = (
  level: CompositionLayer["level"],
  document: CompositionDocument,
): CompositionLayer => ({ level, path: `/${level}.yml`, document });

const doc = (plugins: Record<string, unknown>): CompositionDocument =>
  ({ version: 1, profiles: { default: { plugins } } }) as CompositionDocument;

const fields = {
  "test.alpha": {
    maxSnippets: { type: "number" as const, title: "Max", default: 6 },
    label: { type: "string" as const, title: "Label", default: "none" },
  },
};

const resolve = (layers: CompositionLayer[], known = ["test.alpha"]) =>
  resolveComposition({ profile: "default", layers, known, fields });

describe("composition resolution", () => {
  it.each(["default", "global", "project", "overlay"] as const)(
    "silently preserves uninstalled plugin settings from %s",
    (level) => {
      const result = resolve(
        [
          layer(
            level,
            doc({
              "test.removed": {
                enabled: true,
                config: { retained: "value" },
              },
            }),
          ),
        ],
        [],
      );
      expect(result.warnings).toEqual([]);
      expect(result.plugins["test.removed"]!.config.sources.retained).toBe(
        level,
      );
    },
  );
  it("allows retained settings for an explicitly disabled uninstalled plugin", () => {
    const result = resolve(
      [
        layer("default", doc({ "test.alpha": { enabled: true } })),
        layer(
          "global",
          doc({
            "test.alpha": { enabled: false, config: { label: "retained" } },
          }),
        ),
      ],
      [],
    );
    expect(result.warnings).toEqual([]);
    expect(requestedPlugins(result).size).toBe(0);
    expect(result.plugins["test.alpha"]!.config.values.label).toBe("retained");
  });

  it("silently retains uninstalled plugins enabled by a higher layer", () => {
    const result = resolve(
      [
        layer("global", doc({ "test.alpha": { enabled: false } })),
        layer("overlay", doc({ "test.alpha": { enabled: true } })),
      ],
      [],
    );
    expect(result.warnings).toEqual([]);
  });

  it.each([true, false, null])(
    "ignores project enablement for global plugins: %s",
    (enabled) => {
      const result = resolveComposition({
        profile: "default",
        known: ["test.alpha"],
        fields,
        granted: new Set(["test.alpha"]),
        activationScopes: { "test.alpha": "global" },
        layers: [
          layer("global", doc({ "test.alpha": { enabled: true } })),
          layer(
            "project",
            doc({ "test.alpha": { enabled, config: { label: "project" } } }),
          ),
        ],
      });
      expect(result.plugins["test.alpha"]).toMatchObject({
        enabled: true,
        enabledSource: "global",
      });
      expect(result.plugins["test.alpha"]!.config.values.label).toBe("project");
      expect(result.warnings).toHaveLength(1);
    },
  );

  it("does not enable a global plugin from a project file even with a grant", () => {
    const result = resolveComposition({
      profile: "default",
      known: ["test.alpha"],
      granted: new Set(["test.alpha"]),
      activationScopes: { "test.alpha": "global" },
      layers: [layer("project", doc({ "test.alpha": { enabled: true } }))],
    });
    expect(result.plugins["test.alpha"]!.enabled).toBe(false);
  });
  it("takes the value from the highest layer that set it", () => {
    const resolved = resolve([
      layer("default", doc({ "test.alpha": { enabled: true } })),
      layer("global", doc({ "test.alpha": { enabled: false } })),
      layer("overlay", doc({ "test.alpha": { enabled: true } })),
    ]);
    expect(resolved.plugins["test.alpha"]).toMatchObject({
      enabled: true,
      enabledSource: "overlay",
    });
  });

  it("merges config key by key instead of replacing the whole map", () => {
    const resolved = resolve([
      layer(
        "global",
        doc({ "test.alpha": { config: { maxSnippets: 9, label: "global" } } }),
      ),
      layer("project", doc({ "test.alpha": { config: { maxSnippets: 3 } } })),
    ]);
    expect(resolved.plugins["test.alpha"]!.config.values).toEqual({
      maxSnippets: 3,
      label: "global",
    });
    expect(resolved.plugins["test.alpha"]!.config.sources).toMatchObject({
      maxSnippets: "project",
      label: "global",
    });
  });

  it("treats null as revoking that layer's own setting", () => {
    const resolved = resolve([
      layer(
        "global",
        doc({ "test.alpha": { enabled: true, config: { maxSnippets: 9 } } }),
      ),
      layer(
        "overlay",
        doc({ "test.alpha": { enabled: null, config: { maxSnippets: null } } }),
      ),
    ]);
    expect(resolved.plugins["test.alpha"]).toMatchObject({
      enabled: true,
      enabledSource: "global",
    });
    expect(resolved.plugins["test.alpha"]!.config.values.maxSnippets).toBe(9);
    expect(resolved.plugins["test.alpha"]!.config.sources.maxSnippets).toBe(
      "global",
    );
  });

  it("falls back to the manifest default when no layer sets a key", () => {
    const resolved = resolve([
      layer("default", doc({ "test.alpha": { enabled: true } })),
    ]);
    expect(resolved.plugins["test.alpha"]!.config.values).toEqual({
      maxSnippets: 6,
      label: "none",
    });
    expect(resolved.plugins["test.alpha"]!.config.sources).toMatchObject({
      maxSnippets: "default",
      label: "default",
    });
  });

  it("silently retains configuration for an uninstalled plugin", () => {
    const resolved = resolve([
      layer("global", doc({ "test.missing": { enabled: true } })),
    ]);
    expect(resolved.warnings).toEqual([]);
    expect(resolved.plugins["test.missing"]).toBeDefined();
  });

  it("isolates an invalid config value to the offending plugin", () => {
    const resolved = resolve(
      [
        layer(
          "global",
          doc({
            "test.alpha": { enabled: true, config: { maxSnippets: 3 } },
            "test.beta": { enabled: true, config: { nope: "x" } },
          }),
        ),
      ],
      ["test.alpha", "test.beta"],
    );
    expect(resolved.plugins["test.beta"]!.issues).toHaveLength(1);
    expect(resolved.plugins["test.alpha"]!.issues).toHaveLength(0);
    const requested = requestedPlugins(resolved);
    expect(requested.has("test.alpha")).toBe(true);
    expect(requested.has("test.beta")).toBe(false);
  });

  it("defaults an unmentioned plugin to disabled from the default layer", () => {
    const resolved = resolve([], ["test.alpha", "test.beta"]);
    expect(resolved.plugins["test.beta"]).toMatchObject({
      enabled: false,
      enabledSource: "default",
    });
  });

  it("refuses to enable an unconfirmed plugin from the project layer", () => {
    const resolved = resolve([
      layer("project", doc({ "test.alpha": { enabled: true } })),
    ]);
    expect(resolved.plugins["test.alpha"]!.enabled).toBe(false);
    expect(resolved.warnings.some((w) => w.level === "project")).toBe(true);
  });

  it("allows the project layer to re-enable a plugin the user confirmed", () => {
    const resolved = resolveComposition({
      profile: "default",
      layers: [layer("project", doc({ "test.alpha": { enabled: true } }))],
      known: ["test.alpha"],
      granted: new Set(["test.alpha"]),
      fields,
    });
    expect(resolved.plugins["test.alpha"]).toMatchObject({
      enabled: true,
      enabledSource: "project",
    });
    expect(resolved.warnings).toHaveLength(0);
  });

  it("allows the project layer to disable and to configure", () => {
    const resolved = resolve([
      layer(
        "global",
        doc({ "test.alpha": { enabled: true, config: { maxSnippets: 9 } } }),
      ),
      layer(
        "project",
        doc({ "test.alpha": { enabled: false, config: { maxSnippets: 2 } } }),
      ),
    ]);
    expect(resolved.plugins["test.alpha"]).toMatchObject({
      enabled: false,
      enabledSource: "project",
    });
    expect(resolved.plugins["test.alpha"]!.config.values.maxSnippets).toBe(2);
  });

  it("reports which layers loaded, including a failed one", () => {
    const resolved = resolve([
      layer("default", doc({ "test.alpha": { enabled: true } })),
      { level: "global", path: "/global.yml", error: "bad yaml" },
    ]);
    expect(resolved.layers).toEqual([
      { level: "default", path: "/default.yml", loaded: true },
      {
        level: "global",
        path: "/global.yml",
        loaded: false,
        error: "bad yaml",
      },
    ]);
  });

  it("dumps a resolved view carrying provenance", () => {
    const dumped = dumpComposition(
      resolve([
        layer(
          "global",
          doc({ "test.alpha": { enabled: true, config: { maxSnippets: 4 } } }),
        ),
      ]),
    ) as {
      profile: string;
      plugins: Record<string, Record<string, unknown>>;
    };
    expect(dumped.profile).toBe("default");
    expect(dumped.plugins["test.alpha"]).toMatchObject({
      enabled: true,
      enabledSource: "global",
      config: { maxSnippets: 4, label: "none" },
    });
  });

  it("ignores a profile the document does not define", () => {
    const resolved = resolveComposition({
      profile: "minimal",
      layers: [layer("default", doc({ "test.alpha": { enabled: true } }))],
      known: ["test.alpha"],
      fields,
    });
    expect(resolved.plugins["test.alpha"]!.enabled).toBe(false);
  });

  it("merges config another store owns for that scope", () => {
    const resolved = resolve([
      layer(
        "global",
        doc({
          "test.alpha": { enabled: true, config: { label: "from-file" } },
        }),
      ),
      {
        level: "project",
        path: "/store",
        document: doc({ "test.alpha": { enabled: false } }),
        config: { "test.alpha": { maxSnippets: 2 } },
      },
    ]);
    expect(resolved.plugins["test.alpha"]!.config.values).toEqual({
      maxSnippets: 2,
      label: "from-file",
    });
    expect(resolved.plugins["test.alpha"]!.config.sources).toMatchObject({
      maxSnippets: "project",
      label: "global",
    });
  });

  it("lets the owning store win over a key the same layer's file also sets", () => {
    const resolved = resolve([
      {
        level: "global",
        path: "/store",
        document: doc({ "test.alpha": { config: { maxSnippets: 1 } } }),
        config: { "test.alpha": { maxSnippets: 7 } },
      },
    ]);
    expect(resolved.plugins["test.alpha"]!.config.values.maxSnippets).toBe(7);
  });

  it("counts a layer as loaded when only its store has values", () => {
    const resolved = resolve([
      {
        level: "global",
        path: "/store",
        config: { "test.alpha": { label: "x" } },
      },
    ]);
    expect(resolved.layers[0]).toMatchObject({ level: "global", loaded: true });
  });
});

it.each(["default", "global", "project", "overlay"] as const)(
  "retains dormant missing plugin settings in %s and validates them on reinstall",
  (level) => {
    const layers = [
      layer(
        level,
        doc({
          "test.alpha": {
            enabled: true,
            config: { label: "retained", maxSnippets: "invalid" },
          },
        }),
      ),
    ];
    const dormant = resolve(layers, []);
    expect(dormant.warnings).toEqual([]);
    expect(dormant.plugins["test.alpha"]!.config.values.label).toBe("retained");
    expect(dormant.plugins["test.alpha"]!.issues).toEqual([]);
    expect(requestedPlugins(dormant).size).toBe(0);
    const installed = resolve(layers);
    expect(installed.plugins["test.alpha"]!.issues.length).toBeGreaterThan(0);
    expect(requestedPlugins(installed).size).toBe(0);
  },
);
