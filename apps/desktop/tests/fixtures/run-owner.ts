import { desktopRunClient } from "../../../../tools/test-fixtures/run-client";
import { runOwnerFixture } from "../../../../tools/test-fixtures/run-owner-vitest";
import type { ConversationOwnerFixture } from "./conversation-runtime";

/** Add the actual built execution owner to the same records runtime as the test conversation. */
export async function attachRunOwner(
  owner: ConversationOwnerFixture,
  options: Omit<Parameters<typeof runOwnerFixture>[0], "root" | "runtime"> = {},
) {
  const fixture = await runOwnerFixture({
    ...options,
    root: owner.root,
    runtime: owner.runtime,
  });
  return { ...fixture, service: desktopRunClient(fixture.client) };
}
