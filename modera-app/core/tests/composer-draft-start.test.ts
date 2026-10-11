import { afterEach, expect, test, vi } from "vitest";
import {
  claimComposerDraftStart,
  composerDraftStartBlocked,
  recordComposerDraftReceipt,
  readComposerDraftReceipt,
} from "../apps/desktop/src/renderer/src/app/composer-draft-start";
afterEach(() => vi.unstubAllGlobals());
const scope = {
  projectId: "p",
  workbenchId: "canvas",
  workspaceKey: "one",
  draftId: "draft",
  revision: 0,
};
test("known receipts survive reload, cannot replace another startup and never authorize resending", async () => {
  const disk = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
  });
  const receipt = { sessionId: "native-session", runId: "native-run" };
  expect(() => recordComposerDraftReceipt(scope, receipt)).toThrow(
    "claim changed",
  );
  claimComposerDraftStart(scope);
  expect(() =>
    recordComposerDraftReceipt({ ...scope, revision: 1 }, receipt),
  ).toThrow("claim changed");
  recordComposerDraftReceipt(scope, receipt);
  recordComposerDraftReceipt(scope, receipt);
  expect(() =>
    recordComposerDraftReceipt(scope, { ...receipt, runId: "other" }),
  ).toThrow("claim changed");
  vi.resetModules();
  const fresh =
    await import("../apps/desktop/src/renderer/src/app/composer-draft-start");
  expect(fresh.readComposerDraftReceipt(scope)).toEqual({
    revision: 0,
    state: "started",
    ...receipt,
  });
  expect(fresh.composerDraftStartBlocked(scope)).toBe(true);
  expect(
    fresh.readComposerDraftReceipt({ ...scope, workspaceKey: "other" }),
  ).toBeUndefined();
});
test("uncertain startup remains blocked across fresh module and revision changes", async () => {
  const disk = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
  });
  expect(composerDraftStartBlocked(scope)).toBe(false);
  claimComposerDraftStart(scope);
  expect(() => claimComposerDraftStart(scope)).toThrow("do not resend");
  vi.resetModules();
  const fresh =
    await import("../apps/desktop/src/renderer/src/app/composer-draft-start");
  expect(fresh.composerDraftStartBlocked({ ...scope, revision: 3 })).toBe(true);
  expect(
    fresh.composerDraftStartBlocked({ ...scope, workspaceKey: "two" }),
  ).toBe(false);
  expect(
    fresh.composerDraftStartBlocked({ ...scope, projectId: "other" }),
  ).toBe(false);
});
test("unreadable or failed persistence cannot authorize startup", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("denied");
    },
  });
  expect(composerDraftStartBlocked(scope)).toBe(true);
  expect(() => claimComposerDraftStart(scope)).toThrow();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  expect(() => claimComposerDraftStart(scope)).toThrow("not dispatched");
});
