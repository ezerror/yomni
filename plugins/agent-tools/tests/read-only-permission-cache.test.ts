import { describe, expect, it, vi } from "vitest";
import type {
  PluginCatalogApi,
  PluginCatalogEntry,
  PluginContext,
} from "@anypal/contracts";
import { isReadOnlyToolPermission } from "../../../packages/plugin-sdk/src/tool-authorization";

function fixture(versioned = true) {
  let revision = 1;
  let effect: "read" | "write" = "read";
  const list = vi.fn((): readonly PluginCatalogEntry[] => [
    {
      manifest: {
        id: "example.metadata",
        name: "Metadata",
        version: "1",
        apiVersion: 1,
        main: "test",
        permissions: [],
        declarations: {
          provides: {
            access: [
              {
                id: "example.metadata.read",
                title: "Read",
                description: "Read metadata",
                scope: "global",
                effect,
                target: { kind: "permission", id: "example.metadata.read" },
              },
            ],
          },
        },
      },
      generation: 1,
      enabled: false,
      available: false,
      demandable: false,
      state: "inactive",
      grantedPermissions: [],
    },
  ]);
  const catalog = {
    list,
    changes: () => {
      throw new Error("Synchronous metadata reads must not start a watcher");
    },
  } as PluginCatalogApi;
  if (versioned)
    Object.defineProperty(catalog, "revision", { get: () => revision });
  const host = { catalog } as PluginContext;
  return {
    host,
    list,
    replace() {
      effect = "write";
      revision++;
    },
  };
}

describe("read-only permission declaration cache", () => {
  it("reuses declarations but invalidates synchronously before an asynchronous change event", () => {
    const f = fixture();
    expect(isReadOnlyToolPermission(f.host, "example.metadata.read")).toBe(
      true,
    );
    expect(isReadOnlyToolPermission(f.host, "example.metadata.read")).toBe(
      true,
    );
    expect(isReadOnlyToolPermission(f.host, "unknown.permission")).toBe(false);
    expect(f.list).toHaveBeenCalledTimes(1);
    f.replace();
    expect(isReadOnlyToolPermission(f.host, "example.metadata.read")).toBe(
      false,
    );
    expect(f.list).toHaveBeenCalledTimes(2);
  });
  it("keeps live declaration reads for hosts without a synchronous revision", () => {
    const f = fixture(false);
    expect(isReadOnlyToolPermission(f.host, "example.metadata.read")).toBe(
      true,
    );
    f.replace();
    expect(isReadOnlyToolPermission(f.host, "example.metadata.read")).toBe(
      false,
    );
    expect(f.list).toHaveBeenCalledTimes(2);
  });
});
