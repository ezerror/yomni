import { it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatMessage } from "@modera/contracts";
import { messagePluginAttachments } from "../apps/desktop/src/shared/plugin-message-attachments";
import { PluginMessageAttachments } from "../apps/desktop/src/renderer/src/features/plugin-ui/PluginMessageAttachments";

const state = vi.hoisted(() => ({ enabled: true, owner: "fixture.plugin" }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" } }),
}));
vi.mock(
  "../apps/desktop/src/renderer/src/features/plugin-ui/PluginUiProvider",
  () => ({
    usePluginUi: () => ({
      projectId: "project",
      sessionId: "session",
      descriptors: state.enabled
        ? [
            {
              id: "fixture.plugin.view",
              owner: state.owner,
              slot: "pal.ui.panel",
              hostRenderer: "fixture",
              messagePresentation: true,
            },
          ]
        : [],
    }),
  }),
);
vi.mock(
  "../apps/desktop/src/renderer/src/features/plugin-ui/HostPanelRenderer",
  () => ({
    HostPanelRenderer: ({
      request,
    }: {
      request: { resource: string; presentation: string };
    }) =>
      createElement(
        "output",
        { "data-presentation": request.presentation },
        request.resource,
      ),
  }),
);
const attachment = {
  owner: "fixture.plugin",
  id: "fixture.plugin.view",
  resource: "opaque-reference",
};
const render = () =>
  renderToStaticMarkup(
    createElement(PluginMessageAttachments, {
      items: [attachment, attachment],
    }),
  );

it("mounts an opaque plugin attachment once, without interpreting its resource", () => {
  state.enabled = true;
  state.owner = attachment.owner;
  expect(render()).toBe(
    '<output data-presentation="message">opaque-reference</output>',
  );
});
it("does not render disabled or differently owned contributions", () => {
  state.enabled = false;
  expect(render()).toBe("");
  state.enabled = true;
  state.owner = "other.plugin";
  expect(render()).toBe("");
});
it("reads old routes without copying review presentation or rewriting history", () => {
  const old = {
    changes: [
      {
        owner: attachment.owner,
        panelId: attachment.id,
        resource: attachment.resource,
      },
    ],
  } as unknown as ChatMessage;
  expect(messagePluginAttachments(old)).toEqual([attachment]);
  expect(messagePluginAttachments({ ...old, uiAttachments: [] })).toEqual([]);
  expect(old).not.toHaveProperty("uiAttachments");
});
