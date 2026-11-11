import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type {
  NativeComposerDraftBinding,
  NativeConversationReceipt,
} from "@yomni/contracts";
import type {
  ComposerDraftStart,
  ComposerDraftLookup,
  ComposerDraftCommit,
  ComposerRequestReceipt,
} from "@yomni/contracts/composer-drafts";
export * from "@yomni/contracts/composer-drafts";
/** Public data-only access. Journal state, validation and execution belong to the composer provider. */
export class ComposerClient {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new ComposerClient(this.handle, scope);
  }
  start(input: ComposerDraftStart): Promise<NativeConversationReceipt> {
    return this.handle.call(
      "start",
      input,
      this.scope,
    ) as Promise<NativeConversationReceipt>;
  }
  lookup(input: {
    binding: NativeComposerDraftBinding;
  }): Promise<ComposerDraftLookup | undefined> {
    return this.handle.call("lookup", input, this.scope) as Promise<
      ComposerDraftLookup | undefined
    >;
  }
  commit(input: ComposerDraftCommit): Promise<NativeConversationReceipt> {
    return this.handle.call(
      "commit",
      input,
      this.scope,
    ) as Promise<NativeConversationReceipt>;
  }
  requestReceipt(
    input: ComposerRequestReceipt,
  ): Promise<NativeConversationReceipt> {
    return this.handle.call(
      "requestReceipt",
      input,
      this.scope,
    ) as Promise<NativeConversationReceipt>;
  }
}
