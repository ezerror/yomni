import { expect, test, vi } from "vitest";
import type {
  NativeComposerDraftBinding,
  PluginUiView,
} from "@anypal/contracts";
import { syncWorkbenchDraftReferences } from "../src/frontend/features/chat/sync-workbench-draft-references";

const binding: NativeComposerDraftBinding = {
  projectId: "p",
  workbenchId: "plugin.canvas",
  surfaceId: "surface",
  workspaceKey: "canvas",
  draftId: "draft",
  revision: 3,
  reference: {
    providerId: "draft-provider",
    resourceId: "draft-resource",
    title: "Draft",
    revision: "old",
  },
};
const source = {
  providerId: "nodes",
  resourceId: "node-a",
  title: "A",
  revision: "body-a",
};
const input = {
  request: {
    id: binding.workbenchId,
    projectId: "p",
    sessionId: "",
    locale: "en",
  },
  actionId: "references.sync",
  binding,
  references: [source, { ...source }],
};
function reply(revision = 4): PluginUiView {
  return {
    title: "Canvas",
    children: [],
    conversationView: {
      hasContent: true,
      workspaceKey: "canvas",
      composerDrafts: [
        {
          id: "draft",
          revision,
          reference: { ...binding.reference, revision: "new" },
        },
      ],
    },
  };
}

test.each([3, 4])(
  "reference sync accepts exact no-op or single-edit acknowledgement %s without executing",
  async (revision) => {
    const request = vi.fn(
      async (_request: import("@anypal/contracts").PluginUiRequest) =>
        reply(revision),
    );
    const result = await syncWorkbenchDraftReferences(input, {
      request,
      current: () => true,
    });
    expect(result).toEqual({
      ...binding,
      revision,
      reference: { ...binding.reference, revision: "new" },
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.parse(request.mock.calls[0]![0]!.action!.value!)).toEqual({
      canvasId: "canvas",
      draftId: "draft",
      revision: 3,
      references: [
        { providerId: "nodes", resourceId: "node-a", revision: "body-a" },
      ],
    });
    expect(binding.revision).toBe(3);
  },
);

test.each([
  "switched",
  "workspace",
  "absent",
  "duplicate",
  "older",
  "ahead",
  "fraction",
  "identity",
  "empty-resource",
])(
  "rejects %s acknowledgement without rebinding a different input",
  async (mode) => {
    let current = true;
    const request = vi.fn(async () => {
      const view = reply();
      const data = view.conversationView!,
        draft = data.composerDrafts![0]!;
      if (mode === "switched") current = false;
      if (mode === "workspace") data.workspaceKey = "other";
      if (mode === "absent") data.composerDrafts = [];
      if (mode === "duplicate") data.composerDrafts = [draft, draft];
      if (mode === "older") draft.revision = 2;
      if (mode === "ahead") draft.revision = 5;
      if (mode === "fraction") draft.revision = 3.5;
      if (mode === "identity")
        draft.reference = { ...draft.reference, providerId: "other" };
      if (mode === "empty-resource")
        draft.reference = { ...draft.reference, resourceId: "" };
      return view;
    });
    await expect(
      syncWorkbenchDraftReferences(input, { request, current: () => current }),
    ).rejects.toThrow();
    expect(binding.revision).toBe(3);
  },
);

test("rejects unpinned, conflicting or foreign scope before calling plugin", async () => {
  const request = vi.fn(async () => reply());
  for (const invalid of [
    {
      ...input,
      references: [
        {
          providerId: source.providerId,
          resourceId: source.resourceId,
          title: source.title,
        },
      ],
    },
    { ...input, references: [source, { ...source, revision: "changed" }] },
    { ...input, request: { ...input.request, projectId: "other" } },
    { ...input, request: { ...input.request, id: "other" } },
  ])
    await expect(
      syncWorkbenchDraftReferences(invalid, { request, current: () => true }),
    ).rejects.toThrow();
  await expect(
    syncWorkbenchDraftReferences(input, { request, current: () => false }),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  const many = Array.from({ length: 64 }, (_, i) => ({
    ...source,
    resourceId: `node-${i}`,
  }));
  await syncWorkbenchDraftReferences(
    { ...input, references: many },
    { request, current: () => true },
  );
  expect(request).toHaveBeenCalledTimes(1);
});

test("request callback cannot mutate the caller's binding or returned reference", async () => {
  const view = reply();
  const result = await syncWorkbenchDraftReferences(input, {
    request: async () => view,
    current: (captured) => {
      Object.assign(captured.reference, { title: "tampered" });
      return true;
    },
  });
  expect(binding.reference.title).toBe("Draft");
  Object.assign(view.conversationView!.composerDrafts![0]!.reference, {
    title: "later",
  });
  expect(result.reference.title).toBe("Draft");
});

test("accepts a revision-addressed draft resource without a body pin, matching native draft descriptors", async () => {
  const view = reply();
  const reference = {
    providerId: "draft-provider",
    resourceId: JSON.stringify({
      canvasId: "canvas",
      draftId: "draft",
      revision: 4,
    }),
    title: "Draft",
  };
  view.conversationView!.composerDrafts![0]!.reference = reference;
  const result = await syncWorkbenchDraftReferences(input, {
    request: async () => view,
    current: () => true,
  });
  expect(result.reference).toEqual(reference);
  expect(result.revision).toBe(4);
});

test("propagates only exact submitted consumed references, clearing old ownership on removal", async () => {
  const view = reply();
  view.conversationView!.composerDrafts![0]!.consumedReferences = [
    {
      providerId: source.providerId,
      resourceId: source.resourceId,
      revision: source.revision,
    },
  ];
  const result = await syncWorkbenchDraftReferences(input, {
    request: async () => view,
    current: () => true,
  });
  expect(result.consumedReferences).toEqual(
    view.conversationView!.composerDrafts![0]!.consumedReferences,
  );
  const cleared = reply(4);
  cleared.conversationView!.composerDrafts![0]!.consumedReferences = [];
  const removed = await syncWorkbenchDraftReferences(
    {
      ...input,
      binding: { ...binding, consumedReferences: result.consumedReferences! },
      references: [],
    },
    { request: async () => cleared, current: () => true },
  );
  expect(removed.consumedReferences).toEqual([]);
});

test.each(["identity", "revision", "duplicate"])(
  "rejects unexpected %s consumed references",
  async (mode) => {
    const view = reply();
    const reference = {
      providerId: source.providerId,
      resourceId: mode === "identity" ? "other" : source.resourceId,
      revision: mode === "revision" ? "changed" : source.revision,
    };
    view.conversationView!.composerDrafts![0]!.consumedReferences =
      mode === "duplicate" ? [reference, reference] : [reference];
    await expect(
      syncWorkbenchDraftReferences(input, {
        request: async () => view,
        current: () => true,
      }),
    ).rejects.toThrow();
  },
);
