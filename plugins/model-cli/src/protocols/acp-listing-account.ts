import type { AgentConnection } from "@yomni/contracts";

export class AcpListingRefused extends Error {}

export interface ListingAccount<Auth = AgentConnection["authentication"]> {
  prepare?(
    env: Readonly<NodeJS.ProcessEnv>,
    auth: Auth,
    assertCurrent: () => void,
    purpose: "listing",
  ): Promise<void>;
}

export async function prepareAcpListingAccount<Auth>(
  spec: { account?: ListingAccount<Auth> },
  env: Readonly<NodeJS.ProcessEnv>,
  auth: Auth | undefined,
  assertCurrent: () => void,
) {
  if (auth === undefined) return;
  try {
    await spec.account?.prepare?.(env, auth, assertCurrent, "listing");
  } catch (error) {
    if (error instanceof AcpListingRefused) throw error;
    // A file preparation failure can contain account paths or private data.
    console.warn(
      "CLI account preparation failed. Listing with existing configuration.",
    );
  }
  assertCurrent();
}
