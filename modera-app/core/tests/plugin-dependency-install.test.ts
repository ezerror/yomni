import { expect, it } from "vitest";
import type { PluginManifest, PluginMarketEntry } from "@modera/contracts";
import { resolveInstallPlan } from "../apps/desktop/src/main/plugins/plugin-install-plan";
function pack(name: string, extra: Partial<PluginManifest> = {}) {
  const manifest: PluginManifest = {
    apiVersion: 1,
    id: "example." + name,
    name,
    version: "1.0.0",
    main: "./dist/index.cjs",
    permissions: [],
    declarations: {},
    ...extra,
  };
  const entry: PluginMarketEntry = {
    manifest,
    packageName: "example-plugin-" + name,
    registry: "https://registry.example/",
    integrity: "sha512-fixture",
    sha256: "a".repeat(64),
    url: "https://registry.example/fixture.tgz",
    bytes: 1,
    notes: "",
    minHostVersion: "0.1.0",
    platforms: ["any"],
  };
  return { manifest, entry };
}
const role = pack("subagents", {
  permissions: ["pal.storage.read"],
  provides: {
    "example.subagents.roles": {
      contract: "example.agent-roles",
      apiVersion: 1,
    },
  },
});
const interaction = pack("interaction");
const board = pack("dependency-root", {
  dependencies: [
    { id: role.manifest.id, version: "1.0.0" },
    { id: interaction.manifest.id, version: "1.0.0" },
  ],
  consumes: { roles: { contract: "example.agent-roles", apiVersion: 1 } },
});
it("resolves transitive shared dependencies once, skips optional dependencies and validates service APIs", () => {
  const shared = pack("shared");
  const dependency = { id: shared.manifest.id, version: "1.0.0" };
  const a = pack("a", { dependencies: [dependency] }),
    b = pack("b", { dependencies: [dependency] });
  const root = pack("root", {
    dependencies: [
      { id: a.manifest.id, version: "1.0.0" },
      { id: b.manifest.id, version: "1.0.0" },
      { id: "example.optional", version: "1.0.0", optional: true },
    ],
  });
  expect(
    resolveInstallPlan(
      root.entry,
      [root, a, b, shared].map((item) => item.entry),
      [],
      () => true,
    ).map((item) => item.manifest.id),
  ).toEqual([
    shared.manifest.id,
    a.manifest.id,
    b.manifest.id,
    root.manifest.id,
  ]);
  const bad = pack("subagents", {
    provides: {
      "example.subagents.roles": {
        contract: "example.agent-roles",
        apiVersion: 2,
      },
    },
  });
  expect(() =>
    resolveInstallPlan(
      board.entry,
      [board.entry, bad.entry, interaction.entry],
      [],
      () => true,
      [
        {
          [board.manifest.id]: {
            roles: {
              provider: role.manifest.id,
              service: "example.subagents.roles",
            },
          },
        },
      ],
    ),
  ).toThrow("Service interface incompatible");
});
it("rejects missing, cyclic, conflicting and host-incompatible dependencies", () => {
  expect(() =>
    resolveInstallPlan(board.entry, [board.entry], [], () => true),
  ).toThrow("Dependency unavailable");
  const a = pack("a", {
      dependencies: [{ id: "example.b", version: "1.0.0" }],
    }),
    b = pack("b", { dependencies: [{ id: "example.a", version: "1.0.0" }] });
  expect(() =>
    resolveInstallPlan(a.entry, [a.entry, b.entry], [], () => true),
  ).toThrow("Circular dependency");
  const conflict = pack("interaction", {
    dependencies: [{ id: role.manifest.id, version: "2.0.0" }],
  });
  expect(() =>
    resolveInstallPlan(
      board.entry,
      [board.entry, role.entry, conflict.entry],
      [],
      () => true,
    ),
  ).toThrow("version conflict");
  const unsupported = pack("subagents", {
    requiresHost: { "extension.future": 1 },
  });
  expect(() =>
    resolveInstallPlan(
      board.entry,
      [board.entry, unsupported.entry, interaction.entry],
      [],
      () => true,
    ),
  ).toThrow("Dependency unavailable");
});
