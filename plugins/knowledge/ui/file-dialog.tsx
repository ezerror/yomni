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
  library: "知识库",
  folder: "文件夹",
  document: "文档",
  selection: "所选项目",
};
const actionNames = {
  create: "新建",
  rename: "重命名",
  delete: "删除",
  move: "移动",
  copy: "复制",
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
          for (const item of op.items ?? []) {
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
        ? "部分项目可能已处理。请检查目录中的结果，再重试剩余项目。"
        : "操作未完成，请刷新目录后重试。",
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
          ? actionNames[operation.action] + kindNames[operation.kind]
          : "文件操作"
      }
      description={
        deleting
          ? operation?.kind === "document"
            ? "删除后无法恢复，也会移除原件和检索结果。"
            : "此项下的全部子目录、文档、原件和索引将被删除。"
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
            取消
          </Button>
          <Button
            variant="primary"
            size="small"
            className={deleting ? "knowledge-danger-button" : ""}
            disabled={c.working || (!deleting && !moving && !name.trim())}
            onClick={() => void submit()}
          >
            {operation ? actionNames[operation.action] : "确定"}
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
              label="目标知识库"
              value={libraryId}
              options={(data?.libraries ?? []).map((item) => ({
                value: item.id,
                label:
                  (item.area === "project" ? "项目 / " : "共享 / ") + item.name,
              }))}
              onValueChange={(value) => {
                setLibraryId(value);
                setFolderId("");
              }}
            />
          )}
          <Select
            label="目标文件夹"
            value={folderId || "__root__"}
            options={[
              { value: "__root__", label: "根目录" },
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
                ? "知识库名称"
                : operation?.kind === "folder"
                  ? "文件夹名称"
                  : "文档名称"
            }
            value={name}
            onChange={setName}
            autoFocus
            maxLength={operation?.kind === "document" ? 160 : 80}
            placeholder={
              operation?.kind === "library" ? "例如：产品设计" : "输入名称"
            }
          />
        </form>
      )}
    </Dialog>
  );
}
