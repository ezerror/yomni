import type { Translate, ReviewKey } from "./index";
/** Known domain messages may be translated; arbitrary IPC details remain inspectable. */
export function reviewError(cause: unknown, fallback: ReviewKey, t: Translate) {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const details = String(cause);
  const known: Record<string, ReviewKey> = {
    "No patch available for this file": "review.error.noPatch",
    "No patch available": "review.error.noPatch",
    "Patch is too large to copy": "review.error.patchLarge",
  };
  return { message: t(known[raw] ?? fallback), details };
}
