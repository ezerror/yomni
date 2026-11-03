import { afterEach } from "vitest";
import { createComposerDraftStore } from "../ui/app/composer-draft-store";
import type { ComposerDraftController } from "@anypal/plugin-sdk/composer-ui";
export * from "@anypal/plugin-sdk/composer-ui";

let current: ComposerDraftController | undefined;
let storage: Storage | undefined;
let release: (() => void) | undefined;
export function reopened() {
  release?.();
  current = undefined;
  return store();
}
function store() {
  if (!current || storage !== globalThis.localStorage) {
    release?.();
    storage = globalThis.localStorage;
    // These unit tests exercise logical storage keys. Account isolation is covered using the default adapter.
    current = createComposerDraftStore("fixture", storage);
    release = current.retain();
  }
  return current;
}
afterEach(() => { release?.(); current = undefined; release = undefined; });

export const readComposerDraft: ComposerDraftController["readComposerDraft"] = (...args) => store().readComposerDraft(...args);
export const updateComposerDraft: ComposerDraftController["updateComposerDraft"] = (...args) => store().updateComposerDraft(...args);
export const subscribeComposerDraft: ComposerDraftController["subscribeComposerDraft"] = (...args) => store().subscribeComposerDraft(...args);
export const moveNewComposerDraft: ComposerDraftController["moveNewComposerDraft"] = (...args) => store().moveNewComposerDraft(...args);
export const removeComposerDraft: ComposerDraftController["removeComposerDraft"] = (...args) => store().removeComposerDraft(...args);
export const resetNewComposerDraft: ComposerDraftController["resetNewComposerDraft"] = (...args) => store().resetNewComposerDraft(...args);
export const persistQueueDraft: ComposerDraftController["persistQueueDraft"] = (...args) => store().persistQueueDraft(...args);
export const discardProjectComposerDrafts: ComposerDraftController["discardProjectComposerDrafts"] = (...args) => store().discardProjectComposerDrafts(...args);
export const discardUnsentComposerDraft: ComposerDraftController["discardUnsentComposerDraft"] = (...args) => store().discardUnsentComposerDraft(...args);
export const reconcileUnsentComposerDrafts: ComposerDraftController["reconcileUnsentComposerDrafts"] = (...args) => store().reconcileUnsentComposerDrafts(...args);
export const composerDraftRevision: ComposerDraftController["composerDraftRevision"] = (...args) => store().composerDraftRevision(...args);
export const claimComposerDraftStart: ComposerDraftController["claimComposerDraftStart"] = (...args) => store().claimComposerDraftStart(...args);
export const composerDraftStartBlocked: ComposerDraftController["composerDraftStartBlocked"] = (...args) => store().composerDraftStartBlocked(...args);
export const readComposerDraftReceipt: ComposerDraftController["readComposerDraftReceipt"] = (...args) => store().readComposerDraftReceipt(...args);
export const recordComposerDraftReceipt: ComposerDraftController["recordComposerDraftReceipt"] = (...args) => store().recordComposerDraftReceipt(...args);
export const registerComposerSubmit: ComposerDraftController["registerComposerSubmit"] = (...args) => store().registerComposerSubmit(...args);
export const requestComposerSubmit: ComposerDraftController["requestComposerSubmit"] = (...args) => store().requestComposerSubmit(...args);
