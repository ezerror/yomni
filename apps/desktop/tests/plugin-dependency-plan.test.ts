import { describe, expect, it } from "vitest";
import type { PluginManifest, ServiceBindings } from "@yomni/contracts";
import {
  dependencyImpact,
  resolvePluginDependencyPlan,
} from "../../../packages/plugin-host/src/dependency-plan";

const records = { contract: "example.records", apiVersion: 1 };
const plugin = (
  id: string,
  extra: Partial<PluginManifest> = {},
): PluginManifest => ({
  id,
  name: id,
  version: "1.0.0",
  apiVersion: 1,
  main: "index.js",
  permissions: [],
  declarations: {},
  ...extra,
});
const provider = (id = "example.storage") =>
  plugin(id, {
    provides: { [`${id}.records`]: records },
  });
const consumer = (extra: Partial<PluginManifest> = {}) =>
  plugin("example.ui", {
    consumes: { records: { ...records, autoBind: true } },
    ...extra,
  });
const resolve = (
  manifests: PluginManifest[],
  bindings: ServiceBindings = {},
  wanted = manifests.map((manifest) => manifest.id),
) => resolvePluginDependencyPlan(manifests, new Set(wanted), bindings);

describe("resolved plugin dependency plans", () => {
  it("resolves an empty product without activating installed business plugins", () => {
    const plan = resolvePluginDependencyPlan(
      [consumer(), provider()],
      new Set(),
    );
    expect(plan.order).toEqual([]);
    expect(plan.edges).toEqual([]);
    expect(plan.issues).toEqual([]);
  });

  it("orders a required service before its consumer without an explicit package dependency", () => {
    const manifests = [consumer(), provider()];
    const plan = resolve(manifests);
    expect(plan.issues).toEqual([]);
    expect(plan.order).toEqual(["example.storage", "example.ui"]);
    expect(plan.bindings["example.ui"]?.records).toEqual({
      provider: "example.storage",
      service: "example.storage.records",
    });
    expect(plan.edges).toEqual([
      {
        consumer: "example.ui",
        provider: "example.storage",
        reason: { kind: "service", alias: "records", ...records },
      },
    ]);
    expect(resolve([...manifests].reverse()).order).toEqual(plan.order);
  });

  it("detects an activation cycle crossing package, service and permission edges before any loader is needed", () => {
    const manifests = [
      plugin("example.a", {
        dependencies: [{ id: "example.b", version: "1.0.0" }],
        declarations: {
          provides: {
            permissions: [
              {
                id: "example.a.read",
                title: "Read",
                description: "Read records",
                scope: "global",
              },
            ],
          },
        },
      }),
      plugin("example.b", {
        consumes: { records: { ...records, autoBind: true } },
      }),
      plugin("example.c", {
        permissions: ["example.a.read"],
        provides: { "example.c.records": records },
      }),
      plugin("example.unrelated"),
    ];
    const plan = resolve(manifests);
    expect(plan.order).toEqual(["example.unrelated"]);
    expect([...plan.blocked].sort()).toEqual([
      "example.a",
      "example.b",
      "example.c",
    ]);
    const cycle = plan.issues.find((issue) => issue.code === "CYCLE")!;
    expect(cycle.chain.map((edge) => edge.reason.kind)).toEqual([
      "dependency",
      "service",
      "permission",
    ]);
    expect(cycle.message).toContain("service:records (example.records@1)");
    expect(cycle.message).toContain("permission:example.a.read");
    for (const failure of plan.issues.filter(
      (issue) => issue.code === "CYCLE",
    )) {
      expect(failure.chain[0]?.consumer).toBe(failure.pluginId);
      expect(failure.chain.at(-1)?.provider).toBe(failure.pluginId);
    }
  });

  it("provides a complete blocked reason chain through a required service to a missing package", () => {
    const plan = resolve([
      consumer(),
      plugin("example.storage", {
        dependencies: [{ id: "example.missing", version: "1.0.0" }],
        provides: { "example.storage.records": records },
      }),
    ]);
    const blocked = plan.issues.find(
      (issue) => issue.pluginId === "example.ui",
    )!;
    expect(blocked.code).toBe("DEPENDENCY_BLOCKED");
    expect(
      blocked.chain.map(({ consumer: from, provider: to }) => [from, to]),
    ).toEqual([
      ["example.ui", "example.storage"],
      ["example.storage", "example.missing"],
    ]);
    expect(plan.order).toEqual([]);
  });

  it("separates missing, disabled and exact-version dependency failures", () => {
    const plan = resolve(
      [
        plugin("example.consumer", {
          dependencies: [
            { id: "example.missing", version: "1.0.0" },
            { id: "example.disabled", version: "1.0.0" },
            { id: "example.changed", version: "2.0.0" },
          ],
        }),
        plugin("example.disabled"),
        plugin("example.changed"),
      ],
      {},
      ["example.consumer", "example.changed"],
    );
    expect(plan.issues.map((issue) => issue.code).sort()).toEqual([
      "DEPENDENCY_VERSION_MISMATCH",
      "DISABLED_PLUGIN",
      "MISSING_PLUGIN",
    ]);
    expect(plan.order).toEqual(["example.changed"]);
  });

  it("does not choose arbitrarily between providers or two offerings by the same provider", () => {
    for (const alternatives of [
      [provider("example.a"), provider("example.b")],
      [
        plugin("example.a", {
          provides: { "example.a.first": records, "example.a.second": records },
        }),
      ],
    ]) {
      const plan = resolve([consumer(), ...alternatives]);
      expect(
        plan.issues.find((issue) => issue.pluginId === "example.ui"),
      ).toMatchObject({ code: "AMBIGUOUS_SERVICE" });
      expect(plan.bindings["example.ui"]?.records).toBeUndefined();
    }
  });

  it("honors an explicit choice among candidates and keeps input bindings isolated", () => {
    const bindings: ServiceBindings = {
      "example.ui": {
        records: { provider: "example.b", service: "example.b.records" },
      },
    };
    const plan = resolve(
      [consumer(), provider("example.a"), provider("example.b")],
      bindings,
    );
    expect(plan.issues).toEqual([]);
    expect(plan.edges[0]?.provider).toBe("example.b");
    expect(plan.bindings).not.toBe(bindings);
    expect(plan.bindings["example.ui"]?.records).not.toBe(
      bindings["example.ui"]?.records,
    );
  });

  it.each([
    [
      "MISSING_PLUGIN",
      { provider: "example.absent", service: "example.absent.records" },
      [],
    ],
    [
      "DISABLED_PLUGIN",
      { provider: "example.storage", service: "example.storage.records" },
      [provider()],
    ],
    [
      "MISSING_SERVICE",
      { provider: "example.storage", service: "example.storage.absent" },
      [provider()],
    ],
    [
      "CONTRACT_MISMATCH",
      { provider: "example.storage", service: "example.storage.records" },
      [
        plugin("example.storage", {
          provides: {
            "example.storage.records": {
              ...records,
              contract: "example.other",
            },
          },
        }),
      ],
    ],
    [
      "VERSION_MISMATCH",
      { provider: "example.storage", service: "example.storage.records" },
      [
        plugin("example.storage", {
          provides: {
            "example.storage.records": { ...records, apiVersion: 2 },
          },
        }),
      ],
    ],
    [
      "TRANSPORT_MISMATCH",
      { provider: "example.storage", service: "example.storage.records" },
      [
        plugin("example.storage", {
          provides: {
            "example.storage.records": { ...records, transport: "reference" },
          },
        }),
      ],
    ],
  ] as const)(
    "diagnoses required binding failure %s from metadata",
    (code, binding, providers) => {
      const manifests = [consumer(), ...providers];
      const wanted =
        code === "DISABLED_PLUGIN"
          ? ["example.ui"]
          : manifests.map((manifest) => manifest.id);
      const plan = resolve(
        manifests,
        { "example.ui": { records: binding } },
        wanted,
      );
      expect(
        plan.issues.find((issue) => issue.pluginId === "example.ui")?.code,
      ).toBe(code);
      expect(plan.blocked.has("example.ui")).toBe(true);
    },
  );

  it("degrades optional dependencies and service aliases without inventing mandatory edges", () => {
    const manifests = [
      consumer({
        dependencies: [
          { id: "example.absent", version: "1.0.0", optional: true },
        ],
        consumes: {
          records: {
            ...records,
            autoBind: true,
            optional: true,
            bindingMode: "dynamic",
          },
        },
      }),
      provider("example.a"),
      provider("example.b"),
    ];
    const plan = resolve(manifests);
    expect(plan.issues).toEqual([]);
    expect(plan.edges).toEqual([]);
    expect(plan.order).toContain("example.ui");
    expect(plan.bindings["example.ui"]?.records).toBeUndefined();
    expect(dependencyImpact(plan, ["example.a"]).affected).toEqual([
      "example.a",
    ]);
  });

  it("does not create a self cycle for a permission owner using its own permission", () => {
    const plan = resolve([
      plugin("example.owner", {
        permissions: ["example.owner.read", "yomni.storage.read"],
        declarations: {
          provides: {
            permissions: [
              {
                id: "example.owner.read",
                title: "Read",
                description: "Read records",
                scope: "global",
              },
            ],
          },
        },
      }),
    ]);
    expect(plan.issues).toEqual([]);
    expect(
      plan.permissionProviders["example.owner"]?.["example.owner.read"],
    ).toBe("example.owner");
    expect(plan.edges).toEqual([]);
  });

  it("rejects ambiguous permission ownership even if the duplicate owner is disabled", () => {
    const permission = {
      id: "example.owner.read",
      title: "Read",
      description: "Read records",
      scope: "global" as const,
    };
    const plan = resolve(
      [
        plugin("example.ui", { permissions: [permission.id] }),
        plugin("example.owner", {
          declarations: { provides: { permissions: [permission] } },
        }),
        plugin("example.duplicate", {
          declarations: { provides: { permissions: [permission] } },
        }),
      ],
      {},
      ["example.ui", "example.owner"],
    );
    expect(plan.issues[0]).toMatchObject({
      pluginId: "example.ui",
      code: "AMBIGUOUS_PERMISSION_PROVIDER",
      candidates: ["example.duplicate", "example.owner"],
    });
  });

  it("computes a transitive stop preview with retained edge reasons and excludes unrelated shared consumers", () => {
    const plan = resolve([
      provider(),
      consumer(),
      plugin("example.window", {
        dependencies: [{ id: "example.ui", version: "1.0.0" }],
      }),
      plugin("example.other"),
    ]);
    const impact = dependencyImpact(plan, ["example.storage"]);
    expect(impact.affected).toEqual([
      "example.storage",
      "example.ui",
      "example.window",
    ]);
    expect(impact.stopOrder).toEqual([
      "example.window",
      "example.ui",
      "example.storage",
    ]);
    expect(
      impact.reasons.get("example.window")?.map((edge) => edge.reason.kind),
    ).toEqual(["dependency", "service"]);
    expect(dependencyImpact(plan, ["example.ui"]).affected).toEqual([
      "example.ui",
      "example.window",
    ]);
  });

  it("blocks duplicate plugin identities and rejects a required self-service binding", () => {
    const duplicate = resolve([plugin("example.same"), plugin("example.same")]);
    expect(duplicate.order).toEqual([]);
    expect(duplicate.issues[0]?.code).toBe("DUPLICATE_PLUGIN");
    const self = resolve(
      [
        plugin("example.self", {
          provides: { "example.self.records": records },
          consumes: { records },
        }),
      ],
      {
        "example.self": {
          records: {
            provider: "example.self",
            service: "example.self.records",
          },
        },
      },
    );
    expect(self.order).toEqual([]);
    expect(self.issues[0]?.code).toBe("CYCLE");
  });
});
