import type { NativeComposerDraftSlot } from "@anypal/contracts";

/** Untrusted frame geometry is confined to its own viewport, not host chrome. */
export function composerSlot(
  value: unknown,
  width: number,
  height: number,
): NativeComposerDraftSlot | null {
  if (!value || typeof value !== "object") return null;
  const slot = value as Record<string, unknown>;
  if (
    Object.keys(slot).some(
      (key) =>
        !["draftId", "revision", "x", "y", "width", "height", "scale"].includes(
          key,
        ),
    )
  )
    return null;
  if (
    typeof slot.draftId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      slot.draftId,
    ) ||
    !Number.isSafeInteger(slot.revision) ||
    (slot.revision as number) < 0
  )
    return null;
  for (const key of ["x", "y", "width", "height"] as const)
    if (typeof slot[key] !== "number" || !Number.isFinite(slot[key]))
      return null;
  const result = slot as unknown as NativeComposerDraftSlot;
  if (slot.scale !== undefined && typeof slot.scale !== "number") return null;
  const scale = result.scale ?? 1;
  if (!Number.isFinite(scale) || scale < 0.2 || scale > 2) return null;
  if (
    result.x < 0 ||
    result.y < 0 ||
    result.width / scale < 260 ||
    result.width / scale > 760 ||
    result.height / scale < 120 ||
    result.height / scale > 600 ||
    result.x + result.width > width ||
    result.y + result.height > height
  )
    return null;
  return result;
}
