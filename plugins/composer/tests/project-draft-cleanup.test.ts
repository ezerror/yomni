import { stubFrontendServiceCall } from "../../../tools/test-fixtures/frontend-service";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteHostError } from "@yomni/contracts";
import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import { createComposerDraftStore } from "../ui/app/composer-draft-store";
import { composerDraftKey, publishComposerDraftController, type ChatComposerProps, type ComposerDraftController } from "@yomni/plugin-sdk/composer-ui";
import ComposerView from "../ui/index";

const state = vi.hoisted(() => ({
  drafts: undefined as ComposerDraftController | undefined,
  accept: undefined as ((event: ReturnType<typeof projectEvent>) => void) | undefined,
  cleanups: [] as (() => void)[],
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useState: () => [state.drafts, () => {}],
  useLayoutEffect: (effect: () => void | (() => void)) => { const close = effect(); if (close) state.cleanups.push(close); },
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({ useApplicationPlatform: () => ({ window: { onDelivery: () => () => {} } }) }));
vi.mock("@yomni/plugin-sdk/application-clients", async original => {
  const actual = await original<typeof import("@yomni/plugin-sdk/application-clients")>();
  return { ...actual, useApplicationServices: () => actual.applicationServices(), observeServiceEvents: (_read: unknown, accept: typeof state.accept) => { state.accept = accept; return () => { state.accept = undefined; }; } };
});
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }) }));
vi.mock("@yomni/ui-runtime", () => ({ PluginBeforeComposerSlot: () => null }));
vi.mock("../ui/features/chat/ChatComposer", () => ({ ChatComposer: () => null }));
vi.mock("../ui/features/plugin-ui/PluginComposerSlot", () => ({ PluginComposerSlot: () => null, PluginComposerDockSlot: () => null }));
let closeStore: (() => void) | undefined;
function openDrafts() {
  const value = createComposerDraftStore("fixture", localStorage);
  closeStore = value.retain();
  return value;
}
function projectEvent(ids: string[]) {
  return { snapshot: { items: ids.map(id => ({ id })) } };
}

afterEach(() => {
  for (const close of state.cleanups.splice(0).reverse()) close();
  closeStore?.(); closeStore = undefined; state.drafts = undefined;
  vi.unstubAllGlobals();
});

it("starts a new conversation blank and rejects late writes from its previous composer", () => {
  const entries = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
  });
  const drafts = openDrafts();
  const { composerDraftRevision, updateComposerDraft, resetNewComposerDraft, readComposerDraft } = drafts;
  const key = composerDraftKey("fresh-project");
  const previousRevision = composerDraftRevision(key);
  expect(
    updateComposerDraft(key, { input: "old draft" }, previousRevision),
  ).toBe(true);
  resetNewComposerDraft("fresh-project");
  expect(readComposerDraft(key).input).toBe("");
  expect(entries.has(key)).toBe(false);
  expect(
    updateComposerDraft(key, { input: "late write" }, previousRevision),
  ).toBe(false);
  expect(
    updateComposerDraft(
      key,
      { input: "new draft" },
      composerDraftRevision(key),
    ),
  ).toBe(true);
  expect(readComposerDraft(key).input).toBe("new draft");
});

it("restores a typed project lifecycle error in the renderer realm", async () => {
  const drafts = new Map([["yomni.composer.draft.v1:project:new", "keep"]]);
  vi.stubGlobal("localStorage", {
    get length() {
      return drafts.size;
    },
    key: (index: number) => [...drafts.keys()][index] ?? null,
    removeItem: (key: string) => {
      drafts.delete(key);
    },
  });
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "project-lifecycle",
      message: "项目仍有会话",
      retryable: false,
    },
  }));
  const error = await applicationServices().projects.remove("project").catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "project-lifecycle",
    message: "项目仍有会话",
  });
  expect(drafts.size).toBe(1);
});

it("discards only the removed project's composer drafts after host confirmation", async () => {
  const entries = new Map<string, string>([
    ["yomni.composer.draft.v1:removed:new", "draft"],
    ["yomni.composer.draft.v1:removed:session", "draft"],
    ["yomni.composer.draft.v1:removed-other:new", "keep"],
  ]);
  vi.stubGlobal("localStorage", {
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    removeItem: (key: string) => {
      entries.delete(key);
    },
  });
  const drafts = openDrafts();
  stubFrontendServiceCall(request => {
    if (request.method === "snapshot") return { ok: true, value: projectEvent(["removed", "removed-other"]) };
    expect(request.method).toBe("remove");
    state.accept?.(projectEvent(["removed-other"]));
    return { ok: true, value: undefined };
  });
  publishComposerDraftController("fixture", drafts);
  state.drafts = drafts;
  ComposerView({ accountKey: "fixture" } as ChatComposerProps);
  state.accept?.(projectEvent(["removed", "removed-other"]));
  await applicationServices().projects.remove("removed");
  expect([...entries.keys()]).toEqual([
    "yomni.composer.draft.v1:removed-other:new",
  ]);
  expect(
    drafts.updateComposerDraft(composerDraftKey("removed", "late-session"), {
      input: "late write",
    }),
  ).toBe(false);
  expect([...entries.keys()]).toEqual([
    "yomni.composer.draft.v1:removed-other:new",
  ]);
});
