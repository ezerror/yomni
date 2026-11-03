import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ApplicationPlatform } from "@anypal/contracts/platform-window";
import { ApplicationPlatformProvider } from "@anypal/plugin-sdk/application-react-context";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";

vi.mock("../ui/features/projects/useProjects", () => ({
  useProjects: () => ({
    snapshot: {
      activeId: "saved-project",
      items: [{ id: "saved-project", name: "Saved project", path: "/saved" }],
    },
    busy: false,
    perform: vi.fn(),
  }),
}));
import { ProjectSelector } from "../ui/projects";

it("shows the independent workspace selection while the catalog retains its saved project", async () => {
  const i18n = createInstance();
  await i18n.init({
    lng: "en",
    defaultNS: "core",
    resources: {
      en: { core: { project: { choose: "Choose project" } } },
    },
  });
  const platform = { services: {} } as ApplicationPlatform;
  const render = (selectedProject: string) =>
    renderToStaticMarkup(
      createElement(I18nextProvider, {
        i18n,
        children: createElement(ApplicationPlatformProvider, {
          platform,
          children: createElement(ProjectSelector, { selectedProject }),
        }),
      }),
    );
  expect(render("saved-project")).toContain("Saved project");
  expect(render("independent")).toContain("Choose project");
  expect(render("independent")).not.toContain("Saved project");
});
