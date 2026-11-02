import {
  startConversationRuntime as startCanonicalRuntime,
  type ConversationOwnerOptions,
} from "../../../../tools/test-fixtures/conversation-runtime";
import { desktopConversationClient } from "../../src/main/services/conversation-service";
export * from "../../../../tools/test-fixtures/conversation-runtime";
/** Application tests alone apply the navigation DTO; canonical owner fixtures do not. */
export async function startConversationRuntime(
  options: ConversationOwnerOptions = {},
) {
  const fixture = await startCanonicalRuntime(options);
  return {
    ...fixture,
    conversations: desktopConversationClient(
      fixture.domainClient,
      options.workspaceResources,
    ),
    reopen: async (
      overrides: Omit<ConversationOwnerOptions, "root" | "seed"> = {},
    ) => {
      await fixture.close();
      return startConversationRuntime({
        ...options,
        ...overrides,
        root: fixture.root,
        seed: [],
      });
    },
  };
}
export type ConversationOwnerFixture = Awaited<
  ReturnType<typeof startConversationRuntime>
>;
