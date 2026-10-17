import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TurnChanges } from "../apps/desktop/src/renderer/src/features/chat/TurnChanges";
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" } }),
}));
vi.mock(
  "../apps/desktop/src/renderer/src/features/panels/PanelProvider",
  () => ({ usePanels: () => ({ open() {}, moveToRegion() {} }) }),
);
vi.mock(
  "../apps/desktop/src/renderer/src/features/plugin-ui/PluginUiProvider",
  () => ({
    usePluginUi: () => ({
      descriptors: [{ id: "pal.git.panel", owner: "pal.git", slot: "panel" }],
    }),
  }),
);
it("renders a compact summary with one collapse control and separate filename and directory", () => {
  const output = renderToStaticMarkup(
    createElement(TurnChanges, {
      summary: {
        owner: "pal.git",
        runId: "run",
        resource: '{"runId":"run"}',
        panelId: "pal.git.panel",
        added: 2,
        removed: 1,
        files: [
          { path: "src/app.ts", status: "modified", added: 2, removed: 1 },
        ],
      },
    }),
  );
  expect(output).toContain("1 file changed");
  expect(output).toContain('aria-expanded="true"');
  expect(output).toContain('title="src/app.ts"');
  expect(output).toContain("app.ts");
  expect(output).not.toContain("Collapse files");
  expect(output).not.toContain("<footer");
});
