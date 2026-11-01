import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PluginConfigurationNotice } from "../src/renderer/src/features/settings/plugins/PluginConfigurationNotice";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string }) =>
      options.defaultValue,
  }),
}));
vi.mock("@anypal/ui/dialog", async () => {
  const { createElement } = await import("react");
  return {
    DialogNotice: ({ children }: { children: React.ReactNode }) =>
      createElement("aside", null, children),
  };
});

it("groups configuration diagnostics without fake plugin failures or removal actions", () => {
  const html = renderToStaticMarkup(
    createElement(PluginConfigurationNotice, {
      diagnostics: ["schedule-fixture", "workflow-fixture", "imagegen"].map(
        (name) => ({
          level: "global" as const,
          severity: "warning" as const,
          message: `pal.${name} is configured but not installed`,
        }),
      ),
    }),
  );
  expect(html.match(/<aside>/g)).toHaveLength(1);
  expect(html.match(/<li>/g)).toHaveLength(3);
  expect(html).toContain("插件配置需要检查");
  expect(html).toContain("global: pal.schedule-fixture");
  expect(html).not.toContain("加载失败");
  expect(html).not.toContain("composition:");
  expect(html).not.toContain("<button");
});

it.each([undefined, []])(
  "does not render an empty notice: %j",
  (diagnostics) => {
    expect(
      renderToStaticMarkup(
        createElement(PluginConfigurationNotice, { diagnostics }),
      ),
    ).toBe("");
  },
);
