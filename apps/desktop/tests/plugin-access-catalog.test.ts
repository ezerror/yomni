import { describe, expect, it } from "vitest";
import type { PluginManifest, PluginStatus } from "@anypal/contracts";
import { parsePluginManifest } from "@anypal/plugin-host";
import { collectPluginAccess } from "../src/renderer/src/features/settings/plugins/plugin-access-catalog";
import {
  BUILTIN_ACCESS_COMMANDS,
  BUILTIN_ACCESS_DEFINITIONS,
  requiredHostCapabilities,
} from "@anypal/contracts";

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
  permissions: ["pal.history.read"],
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

describe("plugin access catalogue", () => {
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
    expect(requiredHostCapabilities(source)["pal.plugin.declarations"]).toBe(3);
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
    expect(requiredHostCapabilities(source)["pal.plugin.declarations"]).toBe(3);
    expect(
      requiredHostCapabilities(parsePluginManifest(provider))[
        "pal.plugin.declarations"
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
      status(requester),
      "en",
      [provider],
    );
    expect(
      result.requested.find((row) => row.id === "example.data.history.list"),
    ).toMatchObject({ effect: "read", state: "provider-ready" });
    expect(result.requested.some((row) => row.id.startsWith("service:"))).toBe(
      false,
    );
    expect(
      collectPluginAccess(requester, [], status(requester)).requested.find(
        (row) => row.id === "service:records",
      ),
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
        status(requester),
        "en",
        [updated],
      );
      expect(installed.requested[0]).toMatchObject({
        title: "Update records",
        effect: "write",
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
        status(requester),
      );
      expect(result.requested).toHaveLength(1);
      expect(result.requested[0]).toMatchObject({
        id: "service:records",
        effect: "unspecified",
        state: "provider-missing",
        technicalTarget: "example.history",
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
      status(requester),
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
      status(requester),
    );
    expect(uniqueEnabled.requested).toHaveLength(1);
    expect(uniqueEnabled.requested[0]).toMatchObject({
      id: "example.data.history.list",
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
      status(requester),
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
      pending.requested.find((row) => row.id === "pal.history.read")?.state,
    ).toBe("review");
    const blocked = collectPluginAccess(consumer, installed, status(consumer));
    expect(
      blocked.requested.find((row) => row.id === "example.data.history.list")
        ?.state,
    ).toBe("provider-inactive");
    const active = collectPluginAccess(
      consumer,
      [status(provider)],
      status(consumer),
    );
    expect(
      active.requested.find((row) => row.id === "pal.history.read")?.state,
    ).toBe("active");
    expect(
      active.requested.find((row) => row.id === "example.data.history.list")
        ?.state,
    ).toBe("provider-ready");
    expect(
      collectPluginAccess(consumer, [], status(consumer)).requested.find(
        (row) => row.id === "example.data.history.list",
      )?.state,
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
      status(requester),
    );
    expect(
      requested.catalog.find((row) => row.id === "example.data.export")?.state,
    ).toBe("provider-ready");
  });
});
