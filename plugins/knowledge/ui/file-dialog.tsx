import { useKnowledgeText } from "./i18n.ts";
import React, { useEffect, useState } from "react";
import { Button, Dialog, Input, Select } from "@anypal/ui";
import type { LibraryArea } from "../src/libraries.ts";
import { descendants, folderPath } from "../src/tree.ts";
import type { KnowledgeController } from "./use-knowledge.ts";

export interface FileOperation {
  kind: "library" | "folder" | "document" | "selection";
  action: "create" | "rename" | "delete" | "move" | "copy";
  id?: string | undefined;
  name?: string | undefined;
  libraryId?: string | undefined;
  parentId?: string | undefined;
  version?: number | undefined;
  area?: LibraryArea | undefined;
  items?: {
    id: string;
    kind: "folder" | "document";
    version?: number | undefined;
  }[];
}
const kindNames = {
  library: "Knowledge",
  folder: "Folder",
  document: "Document",
  selection: "selected items",
};
const actionNames = {
  create: "New",
  rename: "Rename",
  delete: "Delete",
  move: "Move",
  copy: "Copy",
};
export function FileDialog({
  operation,
  controller: c,
  onClose,
  onComplete,
}: {
  operation: FileOperation | undefined;
  controller: KnowledgeController;
  onClose: () => void;
  onComplete: (operation: FileOperation) => void;
}) {
  const t = useKnowledgeText();
  const [name, setName] = useState(""),
    [libraryId, setLibraryId] = useState(""),
    [folderId, setFolderId] = useState("");
  useEffect(() => {
    setName(operation?.action === "create" ? "" : (operation?.name ?? ""));
    setLibraryId(operation?.libraryId ?? c.data?.libraryId ?? "");
    setFolderId("");
    if (operation) c.setNotice("");
  }, [operation]);
  const data = c.data,
    target = data?.libraries.find((item) => item.id === libraryId);
  const folderIds =
    operation?.kind === "folder" && operation.id
      ? [operation.id]
      : (operation?.items ?? [])
          .filter((item) => item.kind === "folder")
          .map((item) => item.id);
  const excluded = new Set(
    folderIds.flatMap((id) => [...descendants(target?.folders ?? [], id)]),
  );
  const moving = operation?.action === "move" || operation?.action === "copy",
    deleting = operation?.action === "delete";
  const submit = async () => {
    if (!operation) return;
    const op = operation;
    const ok = await c.run(
      async () => {
        if (op.kind === "selection") {
          if (op.libraryId && op.libraryId !== c.data?.libraryId)
            await c.act("selectLibrary", op.libraryId);
          const currentFolders = c.data?.folders ?? [];
          const chosen = new Set(
            (op.items ?? [])
              .filter((item) => item.kind === "folder")
              .map((item) => item.id),
          );
          // A selected parent already includes its descendants. Process each item once.
          const items = (op.items ?? []).filter((item) => {
            const parentId =
              item.kind === "folder"
                ? currentFolders.find((folder) => folder.id === item.id)
                    ?.parentId
                : c.data?.documents.find((doc) => doc.id === item.id)?.folderId;
            return !folderPath(currentFolders, parentId ?? "").some((folder) =>
              chosen.has(folder.id),
            );
          });
          for (const item of items) {
            if (item.kind === "folder") {
              await c.act(
                op.action === "delete" ? "deleteFolder" : "moveFolder",
                op.action === "delete"
                  ? item.id
                  : JSON.stringify({ id: item.id, parentId: folderId }),
              );
            } else {
              await c.act(
                op.action === "delete"
                  ? "delete"
                  : op.action === "copy"
                    ? "copyDocument"
                    : "moveDocument",
                JSON.stringify({
                  id: item.id,
                  version: item.version,
                  libraryId,
                  folderId,
                }),
              );
            }
          }
        } else if (op.kind === "library") {
          await c.act(
            op.action === "create"
              ? "createLibrary"
              : op.action === "rename"
                ? "renameLibrary"
                : "deleteLibrary",
            op.action === "delete"
              ? op.id
              : JSON.stringify({
                  ...(op.id ? { id: op.id } : {}),
                  name,
                  area: op.area ?? data?.area ?? "project",
                }),
          );
        } else {
          if (op.libraryId && op.libraryId !== c.data?.libraryId)
            await c.act("selectLibrary", op.libraryId);
          if (op.kind === "folder") {
            await c.act(
              op.action === "create"
                ? "createFolder"
                : op.action === "rename"
                  ? "renameFolder"
                  : op.action === "move"
                    ? "moveFolder"
                    : "deleteFolder",
              op.action === "delete"
                ? op.id
                : JSON.stringify({
                    id: op.id,
                    name,
                    parentId: moving
                      ? folderId
                      : (op.parentId ?? data?.folderId ?? ""),
                  }),
            );
          } else if (op.action === "create") {
            if (op.parentId !== undefined)
              await c.act("openFolder", op.parentId);
            await c.act("create");
          } else
            await c.act(
              op.action === "rename"
                ? "renameDocument"
                : moving
                  ? op.action === "copy"
                    ? "copyDocument"
                    : "moveDocument"
                  : "delete",
              JSON.stringify({
                id: op.id,
                version: op.version,
                title: name,
                libraryId,
                folderId,
              }),
            );
        }
      },
      operation.kind === "selection"
        ? t(
            "Some items may have been processed. Check the folder and retry the remaining items.",
          )
        : t("Action failed. Refresh the folder and try again."),
    );
    if (ok) {
      onComplete(op);
      onClose();
    }
  };
  return (
    <Dialog
      open={!!operation}
      onOpenChange={(open) => {
        if (!open && !c.working) onClose();
      }}
      title={
        operation
          ? t(actionNames[operation.action]) +
            (c.locale === "en" ? " " : "") +
            t(kindNames[operation.kind])
          : t("File actions")
      }
      description={
        deleting
          ? operation?.kind === "document"
            ? t(
                "This cannot be undone. The original file and search index will also be removed.",
              )
            : t(
                "All selected items, including their subfolders, documents, originals and indexes, will be deleted.",
              )
          : ""
      }
      className="knowledge-file-dialog"
      footer={
        <>
          <Button
            variant="quiet"
            size="small"
            onClick={onClose}
            disabled={c.working}
          >
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            size="small"
            className={deleting ? "knowledge-danger-button" : ""}
            disabled={c.working || (!deleting && !moving && !name.trim())}
            onClick={() => void submit()}
          >
            {operation ? t(actionNames[operation.action]) : t("Confirm")}
          </Button>
        </>
      }
    >
      {c.notice && (
        <p className="knowledge-dialog-notice" role="alert">
          {c.notice}
        </p>
      )}
      {deleting ? (
        <p className="knowledge-delete-name">{operation?.name}</p>
      ) : moving ? (
        <div className="knowledge-move-fields">
          {(operation?.kind === "document" ||
            (operation?.kind === "selection" && !folderIds.length)) && (
            <Select
              label={t("Destination library")}
              value={libraryId}
              options={(data?.libraries ?? []).map((item) => ({
                value: item.id,
                label:
                  (item.area === "project" ? t("Project /") : t("Shared /")) +
                  item.name,
              }))}
              onValueChange={(value) => {
                setLibraryId(value);
                setFolderId("");
              }}
            />
          )}
          <Select
            label={t("Destination folder")}
            value={folderId || "__root__"}
            options={[
              { value: "__root__", label: t("Root folder") },
              ...(target?.folders ?? [])
                .filter((item) => !excluded.has(item.id))
                .map((item) => ({
                  value: item.id,
                  label: folderPath(target?.folders ?? [], item.id)
                    .map((folder) => folder.name)
                    .join(" / "),
                })),
            ]}
            onValueChange={(value) =>
              setFolderId(value === "__root__" ? "" : value)
            }
          />
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Input
            label={
              operation?.kind === "library"
                ? t("Library name")
                : operation?.kind === "folder"
                  ? t("Folder name")
                  : t("Document name")
            }
            value={name}
            onChange={setName}
            autoFocus
            maxLength={operation?.kind === "document" ? 160 : 80}
            placeholder={
              operation?.kind === "library"
                ? t("For example: Product design")
                : t("Enter a name")
            }
          />
        </form>
      )}
    </Dialog>
  );
}
