import type {
  NativeComposerDraftBinding,
  NativeConversationReceipt,
} from "./plugin-surface";
import type { RunExecutionInput } from "./run-execution";
import type { ComposerContextReference } from "./composer";

export const COMPOSER_DRAFT_EDITS_CONTRACT = {
  contract: "yomni.composer.draft-edits",
  apiVersion: 1,
  transport: "clone",
} as const;
export const COMPOSER_DRAFT_EDIT_TOPIC = "composer.draft.edit";

export type ComposerDraftEdit =
  | {
      readonly text: string;
      readonly textWhenEmpty?: string;
      readonly submitIfEmpty?: boolean;
    }
  | { readonly reference: ComposerContextReference };
export type ComposerDraftEditResult = {
  readonly status: "staged" | "submitted";
};

export type ScopedComposerDraftEdit = ComposerDraftEdit & {
  readonly projectId?: string;
  readonly sessionId?: string;
};
export const COMPOSER_DRAFTS_OWNER = "yomni.composer";
export const COMPOSER_DRAFTS_CONTRACT = {
  contract: "yomni.composer.drafts",
  apiVersion: 1,
  transport: "clone",
} as const;
export const COMPOSER_READ_PERMISSION = "yomni.composer.read";
export const COMPOSER_WRITE_PERMISSION = "yomni.composer.write";
export interface ComposerDraftStart {
  readonly binding: NativeComposerDraftBinding;
  readonly input: Omit<RunExecutionInput, "projectId">;
}
export interface ComposerDraftLookup {
  readonly revision: number;
  readonly receipt?: NativeConversationReceipt;
}
export interface ComposerDraftCommit {
  readonly binding: NativeComposerDraftBinding;
  readonly started: { readonly sessionId: string; readonly runId: string };
}
/** Verify a standard conversation startup in the actual call's optional project scope. */
export interface ComposerRequestReceipt {
  readonly started: { readonly sessionId: string; readonly runId: string };
}
