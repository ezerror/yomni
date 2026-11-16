import type { NativeComposerDraftBinding } from "@yomni/contracts";
import { z } from "zod";

type Scope = Pick<
  NativeComposerDraftBinding,
  "projectId" | "workbenchId" | "workspaceKey" | "draftId" | "revision"
>;

export function createComposerStartJournal(localStorage: Storage) {
const keyFor = (scope: Scope) =>
  `yomni.composer.start.v1:${[scope.projectId ?? "", scope.workbenchId, scope.workspaceKey, scope.draftId].map(encodeURIComponent).join(":")}`;
const receiptSchema = z
  .object({
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    state: z.literal("started"),
    sessionId: z.string().min(1).max(200),
    runId: z.string().min(1).max(200),
  })
  .strict();
function readComposerDraftReceipt(
  scope: Scope,
): z.infer<typeof receiptSchema> | undefined {
  try {
    const text = localStorage.getItem(keyFor(scope));
    if (!text || text.length > 2000) return;
    const value = receiptSchema.safeParse(JSON.parse(text));
    return value.success ? value.data : undefined;
  } catch {
    return;
  }
}

/** Persist a known startup receipt before attempting graph binding; never clear the startup claim. */
function recordComposerDraftReceipt(
  scope: Scope,
  started: { sessionId: string; runId: string },
): void {
  const key = keyFor(scope);
  const current = JSON.parse(localStorage.getItem(key) ?? "null");
  const next = receiptSchema.parse({
    revision: scope.revision,
    state: "started",
    ...started,
  });
  if (
    !current ||
    current.revision !== scope.revision ||
    (current.state !== "uncertain" &&
      JSON.stringify(current) !== JSON.stringify(next))
  )
    throw new Error("Draft startup claim changed; do not resend");
  const record = JSON.stringify(next);
  localStorage.setItem(key, record);
  if (localStorage.getItem(key) !== record)
    throw new Error("Cannot persist started draft receipt; do not resend");
}

/** Any existing or unreadable journal is uncertain, never permission to execute again. */
function composerDraftStartBlocked(scope: Scope): boolean {
  try {
    return localStorage.getItem(keyFor(scope)) !== null;
  } catch {
    return true;
  }
}

function claimComposerDraftStart(scope: Scope): void {
  const key = keyFor(scope);
  if (localStorage.getItem(key) !== null)
    throw new Error("Draft startup is already claimed; do not resend");
  const record = JSON.stringify({
    revision: scope.revision,
    state: "uncertain",
  });
  localStorage.setItem(key, record);
  if (localStorage.getItem(key) !== record)
    throw new Error(
      "Cannot persist draft startup; execution was not dispatched",
    );
}

return {readComposerDraftReceipt,recordComposerDraftReceipt,composerDraftStartBlocked,claimComposerDraftStart};
}
