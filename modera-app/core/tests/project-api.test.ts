import { afterEach, expect, it, vi } from "vitest";
import { RemoteHostError } from "@modera/contracts";
import { projectApi } from "../apps/desktop/src/renderer/src/app/project-api";
import { composerDraftKey, updateComposerDraft } from "../apps/desktop/src/renderer/src/app/composer-draft-store";

afterEach(() => vi.unstubAllGlobals());

it("restores a typed project lifecycle error in the renderer realm", async () => {
  const drafts = new Map([["modera.composer.draft.v1:project:new", "keep"]]);
  vi.stubGlobal("localStorage", {
    get length() { return drafts.size; },
    key: (index: number) => [...drafts.keys()][index] ?? null,
    removeItem: (key: string) => { drafts.delete(key); },
  });
  vi.stubGlobal("window", {
    modera: {
      projects: {
        remove: async () => ({
          ok: false,
          error: {
            code: "INVALID_STATE",
            source: "project-lifecycle",
            message: "项目仍有会话",
            retryable: false,
          },
        }),
      },
    },
  });
  const error = await projectApi.remove("project").catch((cause) => cause);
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
    ["modera.composer.draft.v1:removed:new", "draft"],
    ["modera.composer.draft.v1:removed:session", "draft"],
    ["modera.composer.draft.v1:removed-other:new", "keep"],
  ]);
  vi.stubGlobal("localStorage", {
    get length() { return entries.size; },
    key: (index: number) => [...entries.keys()][index] ?? null,
    removeItem: (key: string) => { entries.delete(key); },
  });
  vi.stubGlobal("window", { modera: { projects: { remove: async () => ({ ok: true, value: undefined }) } } });
  await projectApi.remove("removed");
  expect([...entries.keys()]).toEqual(["modera.composer.draft.v1:removed-other:new"]);
  expect(updateComposerDraft(composerDraftKey("removed", "late-session"), { input: "late write" })).toBe(false);
  expect([...entries.keys()]).toEqual(["modera.composer.draft.v1:removed-other:new"]);
});
