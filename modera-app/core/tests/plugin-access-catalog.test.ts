import { describe, expect, it } from "vitest";
import type { PluginManifest, PluginStatus } from "@modera/contracts";
import { parsePluginManifest } from "@modera/plugin-host";
import { collectPluginAccess } from "../apps/desktop/src/renderer/src/features/settings/plugins/plugin-access-catalog";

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
