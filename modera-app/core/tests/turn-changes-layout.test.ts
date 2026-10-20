import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TurnChanges } from "../apps/desktop/src/renderer/src/features/chat/TurnChanges";
vi.mock("@modera/ui", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: Record<string, unknown>) => createElement("button", props),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  PopoverMorph: () => null,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en" },
    t: (key: string, vars: { file?: string; count?: number } = {}) =>
      ({
        "review.summary.single": `Edited ${vars.file}`,
        "review.summary.edited": `Edited ${vars.count} files`,
        "review.summary.view": "View changes",
      } as Record<string, string>)[key] ?? key,
  }),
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
it("deduplicates a single file summary and includes a hover review entry", () => {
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
  expect(output).toContain("Edited app.ts");
  expect(output).not.toContain("aria-expanded=");
  expect(output).not.toContain('class="turn-changes-files"');
  expect(output).toContain("turn-changes-hover");
  expect(output).toContain("View changes");
  expect(output).not.toContain('title="src/app.ts"');
  expect(output).toContain("app.ts");
  expect(output).not.toContain("Collapse files");
  expect(output).not.toContain("<footer");
});

it("keeps directory before filename without introducing a visual gap", () => {
  const output = renderToStaticMarkup(
    createElement(TurnChanges, {
      summary: {
        owner: "pal.git",
        runId: "run",
        resource: "run",
        panelId: "pal.git.panel",
        added: 1,
        removed: 0,
        files: [
          {
            path: "src\\nested\\app.ts",
            status: "modified",
            added: 1,
            removed: 0,
          },
          { path: "index.html", status: "added", added: 0, removed: 0 },
        ],
      },
    }),
  );
  expect(output).toContain(
    'class="turn-changes-directory" aria-hidden="true">src/nested/</span><span class="turn-changes-filename" aria-hidden="true">app.ts</span>',
  );
  expect(output).toContain('aria-label="src\\nested\\app.ts"');
});
