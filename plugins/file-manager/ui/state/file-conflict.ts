import type { FileData, FileTab } from "./file-tabs";

export type ConflictAction = "edit" | "reject" | "accept";

/** Keep the original base until the user resolves a divergent disk snapshot. */
export function applyDiskSnapshot(tab: FileTab, disk: FileData): FileTab {
  if (tab.file.path !== disk.path) return tab;
  const dirty = tab.content !== tab.saved || !!tab.conflict;
  if (
    dirty &&
    (disk.readOnly || disk.external || disk.previewKind || disk.textPage)
  )
    return { ...tab, conflict: undefined, externalChange: "modified" };
  if (dirty && disk.content !== tab.saved && tab.content !== disk.content)
    return {
      ...tab,
      conflict: { disk },
      externalChange: "modified",
      preview: false,
    };
  // A rewrite of the base, or the same contents saved elsewhere, is not a conflict.
  return {
    ...tab,
    file: disk,
    saved: disk.content,
    content: dirty ? tab.content : disk.content,
    editorRevision:
      !dirty && tab.content !== disk.content
        ? (tab.editorRevision ?? 0) + 1
        : tab.editorRevision,
    conflict: undefined,
    externalChange: undefined,
  };
}

/** Codex's external review: old=disk/new=draft when the draft has edits. */
export function conflictReview(tab: FileTab) {
  if (!tab.conflict) return undefined;
  const disk = tab.conflict.disk;
  return tab.content === tab.saved
    ? { oldContent: tab.content, newContent: disk.content, oldIsDisk: false }
    : { oldContent: disk.content, newContent: tab.content, oldIsDisk: true };
}

/** Only call after revalidating this exact review's disk snapshot. No writes here. */
export function resolveConflict(tab: FileTab, action: ConflictAction): FileTab {
  const review = conflictReview(tab);
  if (!review || !tab.conflict) return tab;
  const disk = tab.conflict.disk;
  return {
    ...tab,
    file: disk,
    saved: disk.content,
    content: action === "reject" ? review.oldContent : review.newContent,
    conflict: undefined,
    externalChange: undefined,
    preview: false,
    editorRevision: (tab.editorRevision ?? 0) + 1,
  };
}
