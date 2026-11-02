import { expect, test, vi } from "vitest";
import { stageWorkbenchDraft } from "../src/frontend/features/chat/stage-workbench-draft";
import type { PluginUiRequest, PluginUiView } from "@anypal/contracts";

const input = {
  request: {
    id: "example.canvas",
    projectId: "p",
    sessionId: "session",
    locale: "en",
  },
  workspaceKey: "canvas",
  actionId: "drafts.stage",
  draftId: "draft",
  source: { sessionId: "session", messageId: "historical-user" },
  draft: { input: "> Selected passage\n\n", attachments: [] },
};
const view: PluginUiView = {
  title: "Canvas",
  children: [],
  conversationView: {
    workspaceKey: "canvas",
    hasContent: true,
    composerDrafts: [
      {
        id: "draft",
        revision: 0,
        reference: {
          providerId: "provider",
          resourceId: "source",
          title: "Context",
        },
      },
    ],
  },
};

test("staging writes an unsent native input only after the exact canvas and draft acknowledgement", async () => {
  const request = vi.fn(async () => view),
    persist = vi.fn(() => true);
  await stageWorkbenchDraft(input, { request, current: () => true, persist });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]).toEqual([
    {
      ...input.request,
      action: {
        id: "drafts.stage",
        value: JSON.stringify({
          canvasId: "canvas",
          draftId: "draft",
          sources: [input.source],
        }),
      },
    },
  ]);
  expect(persist).toHaveBeenCalledWith("draft", input.draft);
});

test.each(["switch", "workspace", "absent", "duplicate", "revision"])(
  "%s staging acknowledgements cannot seed another input",
  async (mode) => {
    let current = true;
    const request = vi.fn(async () => {
      if (mode === "switch") current = false;
      return {
        ...view,
        conversationView: {
          ...view.conversationView!,
          workspaceKey: mode === "workspace" ? "other" : "canvas",
          composerDrafts:
            mode === "absent"
              ? []
              : mode === "duplicate"
                ? [
                    ...view.conversationView!.composerDrafts!,
                    ...view.conversationView!.composerDrafts!,
                  ]
                : mode === "revision"
                  ? view.conversationView!.composerDrafts!.map((draft) => ({
                      ...draft,
                      revision: 1,
                    }))
                  : view.conversationView!.composerDrafts!,
        },
      };
    });
    const persist = vi.fn(() => true);
    await expect(
      stageWorkbenchDraft(input, { request, current: () => current, persist }),
    ).rejects.toThrow("workspace changed");
    expect(persist).not.toHaveBeenCalled();
  },
);

test("revoked scopes and failed persistence never authorize automatic send or fallback branching", async () => {
  const request = vi.fn(async () => view),
    persist = vi.fn(() => false);
  await expect(
    stageWorkbenchDraft(input, { request, current: () => false, persist }),
  ).rejects.toThrow("workspace changed");
  expect(request).not.toHaveBeenCalled();
  await expect(
    stageWorkbenchDraft(input, { request, current: () => true, persist }),
  ).rejects.toThrow("do not send automatically");
  expect(request).toHaveBeenCalledTimes(1);
});

test("follow-up staging verifies every pinned reference before preserving the native draft", async () => {
  const references = [
    { providerId: "nodes", resourceId: "independent", revision: "body" },
  ];
  const next = {
    ...input,
    references,
    draft: {
      ...input.draft,
      references: references.map((reference) => ({
        ...reference,
        title: "Independent",
      })),
    },
  };
  const acknowledgement = {
    ...view,
    conversationView: {
      ...view.conversationView!,
      composerDrafts: [
        {
          ...view.conversationView!.composerDrafts![0]!,
          revision: 1,
          consumedReferences: references,
        },
      ],
    },
  };
  const request = vi.fn(async (_request: PluginUiRequest) => acknowledgement),
    persist = vi.fn(() => true);
  await stageWorkbenchDraft(next, { request, current: () => true, persist });
  expect(JSON.parse(request.mock.calls[0]![0]!.action!.value!)).toMatchObject({
    references,
  });
  expect(persist).toHaveBeenCalledWith("draft", next.draft);
  persist.mockClear();
  for (const consumedReferences of [
    [],
    [{ ...references[0]!, revision: "other" }],
    [...references, ...references],
  ]) {
    await expect(
      stageWorkbenchDraft(next, {
        request: async () => ({
          ...acknowledgement,
          conversationView: {
            ...acknowledgement.conversationView,
            composerDrafts: [
              {
                ...acknowledgement.conversationView.composerDrafts[0]!,
                consumedReferences,
              },
            ],
          },
        }),
        current: () => true,
        persist,
      }),
    ).rejects.toThrow("not captured");
  }
  expect(persist).not.toHaveBeenCalled();
  for (const invalid of [
    [...references, ...references],
    [{ ...references[0]!, revision: "" }],
  ]) {
    await expect(
      stageWorkbenchDraft(
        { ...next, references: invalid },
        { request, current: () => true, persist },
      ),
    ).rejects.toThrow("Invalid");
  }
  expect(request).toHaveBeenCalledTimes(1);
  const many = Array.from({ length: 64 }, (_, i) => ({
    ...references[0]!,
    resourceId: String(i),
  }));
  await stageWorkbenchDraft(
    { ...next, references: many },
    {
      request: async () => ({
        ...acknowledgement,
        conversationView: {
          ...acknowledgement.conversationView,
          composerDrafts: [
            {
              ...acknowledgement.conversationView.composerDrafts[0]!,
              consumedReferences: many,
            },
          ],
        },
      }),
      current: () => true,
      persist,
    },
  );
  expect(persist).toHaveBeenCalledTimes(1);
});
