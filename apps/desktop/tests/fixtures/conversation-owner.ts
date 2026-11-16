import { afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  startConversationRuntime,
  type ConversationOwnerFixture,
  type ConversationOwnerOptions,
} from "./conversation-runtime";
export * from "./conversation-runtime";

const fixtures = new Set<ConversationOwnerFixture>();
const ownedRoots = new Set<string>();
export async function conversationOwner(
  options: ConversationOwnerOptions = {},
): Promise<ConversationOwnerFixture> {
  const root =
    options.root ?? (await mkdtemp(join(tmpdir(), "yomni-conversation-owner-")));
  if (!options.root) ownedRoots.add(resolve(root));
  const fixture = await startConversationRuntime({ ...options, root });
  fixtures.add(fixture);
  fixture.reopen = async (overrides = {}) => {
    await fixture.close();
    return conversationOwner({ ...options, ...overrides, root, seed: [] });
  };
  return fixture;
}
afterEach(async () => {
  await Promise.allSettled([...fixtures].map((fixture) => fixture.close()));
  fixtures.clear();
  for (const root of ownedRoots) {
    if (!root.startsWith(resolve(tmpdir()) + sep + "yomni-conversation-owner-"))
      throw new Error("Unexpected conversation fixture cleanup target");
    await rm(root, { recursive: true, force: true });
  }
  ownedRoots.clear();
});
