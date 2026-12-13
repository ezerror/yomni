import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { PluginPackageRecord, PluginStatus } from "@yomni/contracts";
import { PluginDetail } from "../ui/PluginDetail";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
// The production dialog uses a portal which does not mount during SSR.
vi.mock("@yomni/ui/dialog", async (original) => {
  const ui = await original<typeof import("@yomni/ui/dialog")>();
  return {
    ...ui,
    Dialog: (props: import("@yomni/ui/dialog").DialogProps) =>
      createElement(ui.Dialog, { ...props, presentation: "inline" }),
  };
});
vi.mock("../ui/plugin-api", () => ({ usePluginActions: () => ({}) }));

const installed: PluginStatus = {
  manifest: {
    id: "example.source",
    name: "Source example",
    version: "1.0.0",
    apiVersion: 1,
    main: "dist/index.js",
    permissions: [],
  },
  origin: "installed",
  state: "active",
  enabled: true,
  enabledSource: "global",
  granted: true,
  pendingGrant: false,
  effectiveEnabled: true,
  issues: [],
  tools: [],
  toolDefinitions: [],
  skills: [],
};

const cases: {
  origin: PluginStatus["origin"];
  source?: PluginPackageRecord["source"];
  label: string;
}[] = [
  { origin: "installed", source: "github", label: "GitHub" },
  { origin: "installed", source: "npm", label: "npm" },
  { origin: "installed", source: "local", label: "plugins.installed" },
  { origin: "installed", label: "plugins.installed" },
  { origin: "bundled", label: "plugins.bundled" },
];

it.each(cases)(
  "shows $label once in the summary and defers technical details until opened",
  ({ origin, source, label }) => {
    const item: PluginStatus = {
      ...installed,
      origin,
      ...(source && {
        package: {
          source,
          digest: "fixture",
          archiveSha256: "fixture",
          version: installed.manifest.version,
          installedAt: "2026-01-01T00:00:00.000Z",
          packageName: "@example/source",
        },
      }),
    };
    const noop = () => {};
    const detail = renderToStaticMarkup(
      createElement(PluginDetail, {
        projectId: "",
        item,
        installed: [item],
        enabled: true,
        busy: false,
        onBack: noop,
        onToggle: noop,
        onRemove: noop,
        onReplaceRevision: noop,
        onRestorePackage: noop,
      }),
    );
    expect(detail.split(label)).toHaveLength(2);
    expect(detail).toContain("Access and technical details");
    expect(detail).not.toContain("yomni-extension-access-catalog");
    expect(detail).not.toContain("plugin-detail-technical");
    expect(detail).not.toContain(item.manifest.id);
  },
);
