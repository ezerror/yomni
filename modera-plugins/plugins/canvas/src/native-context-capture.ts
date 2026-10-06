import { createHash } from "node:crypto";
import { z } from "zod";
import { draftSourcesSchema } from "./native-draft-sources";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const nativeContextCaptureSchema = z.object({
  draftId: z.string().uuid(), revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  textHash: digest, textLength: z.number().int().nonnegative().max(40000),
  sources: z.array(z.object({ source: z.string().min(1).max(400), revision: digest, kind: z.enum(["node", "material"]) }).strict()).max(1000),
  roots: draftSourcesSchema,
  topologyHash: digest.optional(),
}).strict();
export type NativeContextCapture = z.infer<typeof nativeContextCaptureSchema>;
export const nativeContextCapturesSchema = z.array(nativeContextCaptureSchema).max(1000);
export const nativeContextHash = (text: string) => createHash("sha256").update(text).digest("hex");

export function recordNativeContextCapture(captures: NativeContextCapture[], capture: NativeContextCapture): void {
  const next = nativeContextCaptureSchema.parse(capture);
  if (captures.some(value => JSON.stringify(value) === JSON.stringify(next))) return;
  if (captures.length >= 1000) throw new Error("Context capture budget exceeded; existing evidence must not be overwritten");
  captures.push(next);
}

/** Compare the exact final graph context block, not a question or evidence substring. */
export function matchNativeContextCapture(captures: readonly NativeContextCapture[], draftId: string, revision: number, nativeText: string): NativeContextCapture | undefined {
  const matches = captures.filter(capture => {
    if (capture.draftId !== draftId || capture.revision !== revision || nativeText.length < capture.textLength) return false;
    const offset = nativeText.length - capture.textLength;
    const header = capture.textLength ? "\n\n[Context: Canvas draft context]\n" : "\n\n[Context: Canvas draft context]";
    return nativeText.slice(0, offset).endsWith(header) && nativeContextHash(nativeText.slice(offset)) === capture.textHash;
  });
  // Identical model text from different graph identities is not proof of one provenance.
  const unique = new Map(matches.map(capture => [JSON.stringify(capture), capture]));
  return unique.size === 1 ? [...unique.values()][0] : undefined;
}
