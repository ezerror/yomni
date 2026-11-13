import { expect, it } from "vitest";
import type { PluginManifest, PluginStatus } from "@yomni/contracts";
import {
  standalonePlugins,
  pluginCatalogEntries,
  bundleMembers,
} from "../ui/plugin-bundles";

function status(
  id: string,
  options: Partial<PluginManifest> = {},
  enabled = true,
): PluginStatus {
  return {
    manifest: {
      id,
      name: id,
      apiVersion: 1,
      version: "1.0.0",
      main: "",
      permissions: [],
      ...options,
    },
    enabled,
    granted: true,
    origin: "installed",
    state: "inactive",
    issues: [],
    toolDefinitions: [],
    tools: [],
    skills: [],
    enabledSource: "global",
    pendingGrant: false,
    effectiveEnabled: false,
    dependents: [],
  };
}
function bundle(id: string, members: string[], enabled = true) {
  return status(
    id,
    { bundle: { members: members.map((id) => ({ id, version: "1.0.0" })) } },
    enabled,
  );
}
const ids = (plugins: readonly PluginStatus[]) =>
  plugins.map((item) => item.manifest.id);

it("lists packages beside independent plugins and keeps disabled members inside their package", () => {
  const root = bundle("example.system", ["example.component"], false);
  const member = status("example.component", {}, false);
  const independent = status("example.independent");
  const skill = status("example.skill", { kind: "skill" });
  const catalog = [root, member, independent, skill];
  expect(pluginCatalogEntries(catalog)).toEqual([root, independent]);
  expect(bundleMembers(root, catalog)).toEqual([member]);
  expect(pluginCatalogEntries([member, independent, skill])).toEqual([
    member,
    independent,
  ]);
});

it("keeps bundled members in their package when disabled without mutating the full catalog", () => {
  const member = status("example.member", {}, false);
  const root = bundle("example.bundle", [member.manifest.id], false);
  const catalog = [
    root,
    member,
    status("example.independent"),
    status("example.skill", { kind: "skill" }),
  ];
  expect(ids(standalonePlugins(catalog))).toEqual(["example.independent"]);
  expect(ids(bundleMembers(root, catalog))).toEqual([member.manifest.id]);
  expect(ids(catalog)).toEqual([
    "example.bundle",
    "example.member",
    "example.independent",
    "example.skill",
  ]);
  expect(member.enabled).toBe(false);
});

it("deduplicates shared and nested membership without hiding unrelated service dependencies", () => {
  const child = status("example.child", {
    dependencies: [{ id: "example.service", version: "1.0.0" }],
  });
  const inner = bundle("example.inner", [child.manifest.id]);
  const outer = bundle("example.outer", [inner.manifest.id], false);
  const shared = bundle("example.shared", [child.manifest.id]);
  expect(
    ids(
      standalonePlugins([
        child,
        inner,
        outer,
        shared,
        status("example.service"),
      ]),
    ),
  ).toEqual(["example.service"]);
});

it("keeps present declared members grouped when another member is missing or incompatible", () => {
  const root = bundle("example.bundle", ["example.member", "example.missing"]);
  const member = status("example.member", { version: "2.0.0" });
  expect(
    ids(standalonePlugins([root, member, status("example.independent")])),
  ).toEqual(["example.independent"]);
  expect(ids(bundleMembers(root, [root, member]))).toEqual([
    member.manifest.id,
  ]);
});

it("returns members to the standalone catalog after the last declaring bundle is removed", () => {
  const member = status("example.member");
  const a = bundle("example.a", [member.manifest.id]);
  const b = bundle("example.b", [member.manifest.id]);
  expect(standalonePlugins([a, b, member])).toEqual([]);
  expect(standalonePlugins([b, member])).toEqual([]);
  expect(standalonePlugins([member])).toEqual([member]);
});
