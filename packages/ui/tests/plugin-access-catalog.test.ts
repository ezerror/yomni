import { describe, expect, it } from "vitest";
import type {
  PluginManifest,
  PluginStatus,
  PluginServiceConnection,
} from "@yomni/contracts";
import { parsePluginManifest } from "@yomni/plugin-host";
import { summarizeOperations } from "../src/extension-access-summary";
import { collectPluginAccess } from "../src/plugin-access-catalog";
import {
  BUILTIN_ACCESS_COMMANDS,
  BUILTIN_ACCESS_DEFINITIONS,
  requiredHostCapabilities,
} from "@yomni/contracts";

const provider: PluginManifest = {
  apiVersion: 1,
  id: "example.data",
  name: "Example Data",
  version: "1.0.0",
  main: "index.js",
  permissions: [],
  provides: {
    "example.data.history": { contract: "example.history", apiVersion: 1 },
  },
  declarations: {
    provides: {
      access: [
        {
          id: "example.data.history.list",
          title: "List records",
          description: "Read project records",
          effect: "read",
          scope: "project",
          target: {
            kind: "service-method",
            contract: "example.history",
            operation: "list",
          },
        },
      ],
    },
  },
};
const consumer: PluginManifest = {
  apiVersion: 1,
  id: "example.viewer",
  name: "Example Viewer",
  version: "1.0.0",
  main: "index.js",
  permissions: ["yomni.history.read"],
  consumes: {
    records: { contract: "example.history", apiVersion: 1, autoBind: true },
  },
  declarations: {
    consumes: {
      access: [
        { id: "example.data.history.list", reason: "Show project records" },
      ],
    },
  },
};
const status = (
  manifest: PluginManifest,
  granted = true,
  effectiveEnabled = true,
) => ({ manifest, granted, effectiveEnabled }) as PluginStatus;
const connected = (
  manifest = consumer,
  state: PluginServiceConnection["state"] = "connected",
  binding: PluginServiceConnection["binding"] | null = {
    provider: provider.id,
    service: "example.data.history",
  },
) =>
  ({
    ...status(manifest),
    serviceConnections: [
      {
        alias: "records",
        requirement: manifest.consumes!.records!,
        state,
        binding: binding ?? undefined,
        restartRequired: false,
      },
    ],
  }) as PluginStatus;

describe("plugin access catalogue", () => {
  it("distinguishes consumers declaring a method from clients bound to its service", () => {
    const observer = {
      ...consumer,
      id: "example.observer",
      name: "Observer",
      locales: { zh: { name: "观察者" } },
      declarations: {},
    };
    const installed = [status(consumer), connected(observer)];
    const provided = collectPluginAccess(
      provider,
      installed,
      status(provider),
      "zh-CN",
    ).provided;
    expect(provided[0]).toMatchObject({
      declaredBy: ["Example Viewer"],
      serviceClients: ["观察者"],
    });
    const preview = collectPluginAccess(provider, installed).provided[0];
    expect(preview?.declaredBy).toBeUndefined();
    expect(preview?.serviceClients).toBeUndefined();
    for (const inactive of [
      connected(observer, "provider-disabled"),
      connected(observer, "connected", {
        provider: "example.alternate",
        service: "example.data.history",
      }),
      connected(observer, "connected", {
        provider: provider.id,
        service: "example.unrelated",
      }),
    ]) {
      const row = collectPluginAccess(provider, [inactive], status(provider))
        .provided[0];
      expect(row?.serviceClients).toBeUndefined();
      expect(row?.declaredBy).toBeUndefined();
    }
  });

  it("retains each target in a collapsed entry and keeps changes in scope, provider or status separate", () => {
    const row = collectPluginAccess(provider, [], status(provider))
      .provided[0]!;
    const other = {
      ...row,
      id: "example.data.history.open",
      technicalTarget: "example.history.open",
      parameters: ["project"],
    };
    const summary = summarizeOperations([
      row,
      other,
      { ...row, id: "other.provider", providerId: "example.alternate" },
      { ...row, id: "other.scope", scope: "global" },
      { ...row, id: "other.state", state: "provider-inactive" },
      { ...row, id: "other.optional", optional: true },
      { ...row, id: "other.clients", serviceClients: ["Example Viewer"] },
      { ...row, id: "other.effects", effects: ["read", "write"] },
    ]);
    expect(summary).toHaveLength(7);
    expect(summary[0]).toEqual([row, other]);
  });
  it("marks optional permissions in the same requested-access inventory, including missing providers", () => {
    const optional = {
      ...consumer,
      permissions: ["yomni.history.read", "example.missing.read"],
      optionalPermissions: ["example.missing.read"],
    };
    const entries = collectPluginAccess(
      optional,
      [],
      status(optional),
    ).requested;
    expect(
      entries.find((entry) => entry.id === "example.missing.read"),
    ).toMatchObject({
      optional: true,
      requested: true,
      state: "provider-missing",
    });
    expect(
      entries.find((entry) => entry.id === "yomni.history.read")?.optional,
    ).toBe(false);
    expect(
      entries.filter((entry) => entry.id === "example.missing.read"),
    ).toHaveLength(1);
  });
  it("uses the actual provider's operation description for a contract-based request", () => {
    const alternative: PluginManifest = {
      ...provider,
      id: "example.alternative",
      name: "Alternative Data",
      provides: {
        "example.alternative.history": {
          contract: "example.history",
          apiVersion: 1,
        },
      },
      declarations: {
        provides: {
          access: [
            {
              ...provider.declarations!.provides!.access![0]!,
              id: "example.alternative.list",
              title: "Read alternative records",
            },
          ],
        },
      },
    };
    const source = connected(consumer, "connected", {
      provider: alternative.id,
      service: "example.alternative.history",
    });
    const result = collectPluginAccess(
      consumer,
      [status(provider), status(alternative)],
      source,
    );
    const services = result.requested.filter((row) => row.connection);
    expect(services).toHaveLength(1);
    expect(services[0]).toMatchObject({
      providerId: alternative.id,
      providerName: "Alternative Data",
      title: "Read alternative records",
      reason: "Show project records",
    });
    expect(
      result.requested.some((row) => row.id === "example.data.history.list"),
    ).toBe(false);
  });
  it("does not infer a connection when the runtime snapshot is absent", () => {
    const result = collectPluginAccess(
      consumer,
      [status(provider)],
      status(consumer),
    );
    expect(
      result.requested.find((row) => row.id === "service:records"),
    ).toMatchObject({
      state: "connection-unknown",
      providerName: "Connection unknown",
    });
    expect(result.requested.some((row) => row.state === "provider-ready")).toBe(
      false,
    );
  });

  it("keeps aliases distinct when the same contract is bound twice", () => {
    const requester = {
      ...consumer,
      declarations: {},
      consumes: { ...consumer.consumes, archived: consumer.consumes!.records! },
    };
    const source = connected(requester);
    const connections = [
      ...source.serviceConnections!,
      { ...source.serviceConnections![0]!, alias: "archived" },
    ];
    const result = collectPluginAccess(requester, [status(provider)], {
      ...source,
      serviceConnections: connections,
    });
    expect(result.requested.map((row) => row.id)).toContain(
      "service:records:example.data.history.list",
    );
    expect(result.requested.map((row) => row.id)).toContain(
      "service:archived:example.data.history.list",
    );
  });
  it("preserves business groups, translated tags and compound effects through parsing", () => {
    const declaration = {
      ...provider.declarations!.provides!.access![0]!,
      group: {
        id: "example.records",
        title: "Records",
        locales: { "zh-CN": { title: "记录" } },
      },
      tags: [
        {
          id: "example.local",
          title: "Local",
          locales: { zh: { title: "本地" } },
        },
      ],
      effects: ["read", "write"] as const,
    };
    const source = parsePluginManifest({
      ...provider,
      declarations: { provides: { access: [declaration] } },
    });
    const row = collectPluginAccess(source, [], undefined, "zh-CN")
      .provided[0]!;
    expect(row.group).toEqual({ id: "example.records", title: "记录" });
    expect(row.tags).toEqual([{ id: "example.local", title: "本地" }]);
    expect(row.effects).toEqual(["read", "write"]);
    expect(requiredHostCapabilities(source)["yomni.plugin.declarations"]).toBe(
      3,
    );
    expect(() =>
      parsePluginManifest({
        ...provider,
        declarations: {
          provides: { access: [{ ...declaration, effects: ["write"] }] },
        },
      }),
    ).toThrow();
  });

  it("requires the new declaration contract for an explicit empty tag list", () => {
    const source = parsePluginManifest({
      ...provider,
      declarations: {
        provides: {
          access: [
            { ...provider.declarations!.provides!.access![0], tags: [] },
          ],
        },
      },
    });
    expect(requiredHostCapabilities(source)["yomni.plugin.declarations"]).toBe(
      3,
    );
    expect(
      requiredHostCapabilities(parsePluginManifest(provider))[
        "yomni.plugin.declarations"
      ],
    ).toBe(1);
  });

  it("keeps described private commands out of the public catalog", () => {
    const command = {
      id: "example.data.settings",
      title: "Settings",
      visibility: "private" as const,
      readOnly: true,
      requiredPermissions: [],
      inputSchema: {
        type: "object",
        properties: { scope: { type: "string" } },
      },
    };
    const source = parsePluginManifest({
      ...provider,
      declarations: {
        provides: {
          commands: [command],
          access: [
            {
              ...provider.declarations!.provides!.access![0],
              id: command.id,
              target: { kind: "command", id: command.id },
              group: { id: "example.records", title: "Records" },
            },
          ],
        },
      },
    });
    const result = collectPluginAccess(source, [], undefined);
    expect(result.provided).toHaveLength(1);
    expect(result.provided[0]).toMatchObject({
      commandVisibility: "private",
      effect: "read",
      parameters: ["scope"],
    });
    expect(result.catalog.some((row) => row.id === command.id)).toBe(false);
  });

  it("expands service operations without a redundant incomplete dependency row", () => {
    const requester = { ...consumer, declarations: {} };
    const result = collectPluginAccess(
      requester,
      [status(provider)],
      connected(requester),
      "en",
      [provider],
    );
    expect(
      result.requested.find(
        (row) => row.id === "service:records:example.data.history.list",
      ),
    ).toMatchObject({ effect: "read", state: "provider-ready" });
    expect(result.requested.some((row) => row.id === "service:records")).toBe(
      false,
    );
    expect(
      collectPluginAccess(
        requester,
        [],
        connected(requester, "provider-missing", null),
      ).requested.find((row) => row.id === "service:records"),
    ).toMatchObject({ effect: "unspecified", state: "provider-missing" });
  });

  it("reviews the planned dependency revision while retaining its installed availability", () => {
    const requester: PluginManifest = {
      ...consumer,
      permissions: [],
      declarations: {},
    };
    const updated: PluginManifest = {
      ...provider,
      version: "2.0.0",
      declarations: {
        provides: {
          access: [
            {
              ...provider.declarations!.provides!.access![0]!,
              title: "Update records",
              description: "Save updated project records",
              effect: "write",
            },
          ],
        },
      },
    };
    const preview = collectPluginAccess(
      requester,
      [status(provider)],
      undefined,
      "en",
      [updated],
    );
    expect(preview.requested).toHaveLength(1);
    expect(preview.requested[0]).toMatchObject({
      title: "Update records",
      description: "Save updated project records",
      effect: "write",
      state: "review",
    });
    for (const [enabled, state] of [
      [true, "provider-ready"],
      [false, "provider-inactive"],
    ] as const) {
      const installed = collectPluginAccess(
        requester,
        [status(provider, true, enabled)],
        connected(requester, enabled ? "connected" : "provider-disabled"),
        "en",
        [updated],
      );
      expect(installed.requested[0]).toMatchObject({
        title: "List records",
        effect: "read",
        state,
      });
    }
  });

  it.each([
    { reason: "version", apiVersion: 2, transport: "clone" as const },
    { reason: "transport", apiVersion: 1, transport: "reference" as const },
  ])(
    "does not expand a service with an incompatible $reason",
    ({ apiVersion, transport }) => {
      const requester: PluginManifest = {
        ...consumer,
        permissions: [],
        declarations: {},
      };
      const incompatible: PluginManifest = {
        ...provider,
        provides: {
          "example.data.history": {
            contract: "example.history",
            apiVersion,
            transport,
          },
        },
      };
      const result = collectPluginAccess(
        requester,
        [status(incompatible)],
        connected(
          requester,
          apiVersion === 2 ? "version-mismatch" : "transport-mismatch",
        ),
      );
      expect(result.requested).toHaveLength(1);
      expect(result.requested[0]).toMatchObject({
        id: "service:records",
        effect: "unspecified",
        state: "provider-missing",
        technicalTarget: "records: example.data.history",
      });
      expect(
        result.catalog.find((row) => row.id === "example.data.history.list"),
      ).toMatchObject({ requested: false, state: "not-requested" });
    },
  );

  it("keeps ambiguous service providers as a binding decision instead of consuming every provider", () => {
    const requester: PluginManifest = {
      ...consumer,
      permissions: [],
      declarations: {},
    };
    const alternative: PluginManifest = {
      ...provider,
      id: "example.alternative",
      name: "Alternative Data",
      provides: {
        "example.alternative.history": {
          contract: "example.history",
          apiVersion: 1,
        },
      },
      declarations: {
        provides: {
          access: [
            {
              ...provider.declarations!.provides!.access![0]!,
              id: "example.alternative.history.list",
            },
          ],
        },
      },
    };
    const result = collectPluginAccess(
      requester,
      [status(provider), status(alternative)],
      connected(requester, "binding-ambiguous", null),
    );
    expect(result.requested).toHaveLength(1);
    expect(result.requested[0]).toMatchObject({
      id: "service:records",
      effects: [],
      state: "binding-required",
    });
    for (const id of [
      "example.data.history.list",
      "example.alternative.history.list",
    ]) {
      expect(result.catalog.find((row) => row.id === id)).toMatchObject({
        requested: false,
        state: "not-requested",
      });
    }
    const uniqueEnabled = collectPluginAccess(
      requester,
      [status(provider), status(alternative, true, false)],
      connected(requester),
    );
    expect(uniqueEnabled.requested).toHaveLength(1);
    expect(uniqueEnabled.requested[0]).toMatchObject({
      id: "service:records:example.data.history.list",
      effect: "read",
      state: "provider-ready",
    });
  });

  it("keeps legacy effects unknown and shows read-only mode as a separate tag", () => {
    const source: PluginManifest = {
      ...provider,
      declarations: {
        provides: {
          commands: [true, false].map((readOnly, index) => ({
            id: `example.data.legacy${index}`,
            title: "Legacy",
            readOnly,
            requiredPermissions: [],
            inputSchema: {},
          })),
        },
      },
    };
    const result = collectPluginAccess(source, []);
    expect(result.provided.map((row) => row.effect)).toEqual([
      "unspecified",
      "unspecified",
    ]);
    expect(result.provided.map((row) => row.effects)).toEqual([
      ["unspecified"],
      ["unspecified"],
    ]);
    expect(result.provided[0]?.tags).toEqual([
      { id: "read-only-mode", title: "Available in read-only mode" },
    ]);
    expect(result.provided[1]?.tags).toEqual([]);
    const requester: PluginManifest = {
      ...consumer,
      consumes: {},
      declarations: {
        consumes: {
          commands: [
            { id: "example.data.legacy0", reason: "Show legacy data" },
          ],
        },
      },
    };
    const consumed = collectPluginAccess(
      requester,
      [status(source)],
      connected(requester),
      "zh-CN",
    );
    expect(
      consumed.requested.find((row) => row.id === "example.data.legacy0"),
    ).toMatchObject({
      effect: "unspecified",
      effects: ["unspecified"],
      tags: [{ id: "read-only-mode", title: "支持只读模式" }],
    });
  });

  it("describes every public host command with a business group and concrete effects", () => {
    for (const command of BUILTIN_ACCESS_COMMANDS) {
      const definition = BUILTIN_ACCESS_DEFINITIONS.find(
        (entry) =>
          entry.target.kind === "command" && entry.target.id === command.id,
      );
      expect(definition, command.id).toBeDefined();
      expect(definition!.group?.title, command.id).toBeTruthy();
      expect(definition!.locales?.zh?.description, command.id).toBeTruthy();
    }
  });
  it("accepts a provider operation and rejects mismatched targets", () => {
    expect(
      parsePluginManifest(provider).declarations?.provides?.access,
    ).toHaveLength(1);
    expect(() =>
      parsePluginManifest({
        ...provider,
        declarations: {
          provides: {
            access: [
              {
                ...provider.declarations!.provides!.access![0],
                target: {
                  kind: "service-method",
                  contract: "example.missing",
                  operation: "list",
                },
              },
            ],
          },
        },
      }),
    ).toThrow("Access target service");
  });

  it("separates declaration, approval, and provider availability", () => {
    const installed = [status(provider, true, false)];
    const pending = collectPluginAccess(
      consumer,
      installed,
      status(consumer, false),
    );
    expect(
      pending.requested.find((row) => row.id === "yomni.history.read")?.state,
    ).toBe("review");
    const blocked = collectPluginAccess(
      consumer,
      installed,
      connected(consumer, "provider-disabled"),
    );
    expect(
      blocked.requested.find(
        (row) => row.id === "service:records:example.data.history.list",
      )?.state,
    ).toBe("provider-inactive");
    const active = collectPluginAccess(
      consumer,
      [status(provider)],
      connected(),
    );
    expect(
      active.requested.find((row) => row.id === "yomni.history.read")?.state,
    ).toBe("active");
    expect(
      active.requested.find(
        (row) => row.id === "service:records:example.data.history.list",
      )?.state,
    ).toBe("provider-ready");
    expect(
      collectPluginAccess(
        consumer,
        [],
        connected(consumer, "provider-missing", null),
      ).requested.find((row) => row.id === "service:records")?.state,
    ).toBe("provider-missing");
    expect(
      active.catalog.find((row) => row.id === "example.data.history.list")
        ?.requested,
    ).toBe(true);
    expect(active.provided).toHaveLength(0);
  });

  it("shows the reviewed manifest when an older revision is installed", () => {
    const older = {
      ...provider,
      declarations: {},
    };
    const preview = collectPluginAccess(provider, [status(older)]);
    expect(preview.provided.map((row) => row.id)).toEqual([
      "example.data.history.list",
    ]);
  });

  it("lists every declared command while keeping internal commands out of the public catalog", () => {
    const manifest: PluginManifest = {
      ...provider,
      declarations: {
        provides: {
          ...provider.declarations?.provides,
          commands: [
            {
              id: "example.data.export",
              title: "Export records",
              visibility: "public",
              requiredPermissions: [],
              inputSchema: { type: "object" },
            },
            {
              id: "example.data.cleanup",
              title: "Clean up cache",
              visibility: "private",
              requiredPermissions: [],
              inputSchema: { type: "object" },
            },
          ],
        },
      },
    };
    const result = collectPluginAccess(
      manifest,
      [status(manifest)],
      status(manifest),
    );
    expect(result.provided.map((row) => row.id)).toEqual([
      "example.data.history.list",
      "example.data.export",
      "example.data.cleanup",
    ]);
    expect(result.catalog.some((row) => row.id === "example.data.export")).toBe(
      true,
    );
    expect(
      result.catalog.some((row) => row.id === "example.data.cleanup"),
    ).toBe(false);
    expect(
      result.provided.find((row) => row.id === "example.data.cleanup"),
    ).toMatchObject({
      effect: "unspecified",
      commandVisibility: "private",
    });
    const requester: PluginManifest = {
      ...consumer,
      declarations: {
        consumes: {
          commands: [{ id: "example.data.export", reason: "Export records" }],
        },
      },
    };
    const requested = collectPluginAccess(
      requester,
      [status(manifest)],
      connected(requester),
    );
    expect(
      requested.catalog.find((row) => row.id === "example.data.export")?.state,
    ).toBe("provider-ready");
  });
});
