import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button, Dialog, Menu, Textarea, Tooltip } from "@yomni/ui";
import {
  History,
  MessageSquare,
  Pencil,
  ChevronLeft,
  ChevronRight,
} from "@yomni/ui/icons";
import type { PluginFrontendApi } from "@yomni/contracts";
import type { OfficeDocument } from "../../src/document-versions";
import { officePages, type OfficeField } from "./office-archive";
import type { FileData } from "../state/file-tabs";
import { canPreview, LayoutFallback, OfficeLayout } from "./OfficeLayout";
import css from "./office.css?raw";

export type OfficeApi = Pick<PluginFrontendApi, "command" | "toast"> & {
  services?: PluginFrontendApi["services"];
};

export function OfficeEditor({
  file,
  sourcePath,
  api,
  visible,
  locale,
  onSaved,
  children,
}: {
  file: FileData;
  sourcePath: string;
  api: OfficeApi;
  locale: string;
  visible: boolean;
  onSaved(version: string): void;
  children: React.ReactNode;
}) {
  const [data, setData] = useState<OfficeDocument>();
  const [fallback, setFallback] = useState(false);
  const [revision, setRevision] = useState("");
  const [page, setPage] = useState(0);
  const [fieldsOnly, setFieldsOnly] = useState(false);
  const [zoom, setZoom] = useState(0);
  const [selection, setSelection] = useState<OfficeField>();
  const [offset, setOffset] = useState(0);
  const [edit, setEdit] = useState<{
    field: OfficeField;
    draft: string;
    version: string;
  }>();
  const [saving, setSaving] = useState(false);
  const [quote, setQuote] = useState("");
  const request = useRef(0);
  const zh = locale.startsWith("zh");
  const tr = (en: string, cn: string) => (zh ? cn : en);
  const sheet = /\.xlsx$/i.test(file.path);
  const slide = /\.pptx$/i.test(file.path);
  const read = (input: Record<string, unknown>) =>
    api.command
      .execute<{
        document: OfficeDocument;
      }>("yomni.file-manager.document", { path: file.path, ...input })
      .then((result) => result.document);
  const toast = (text: string, error = true) =>
    void api.toast
      .show({ text, level: error ? "error" : "success" })
      .catch(() => {});
  useEffect(() => {
    if (
      !visible ||
      saving ||
      edit ||
      (revision && selected.current === revision) ||
      (!revision && data?.stamp === file.version && !selected.current)
    )
      return;
    const seq = ++request.current;
    setFallback(false);
    setQuote("");
    void read(revision ? { action: "preview", revision } : { action: "read" })
      .then((value) => {
        if (seq !== request.current) return;
        selected.current = revision;
        setData(value);
      })
      .catch(() => {
        if (seq !== request.current) return;
        if (revision) {
          setRevision("");
          toast(
            tr(
              "Reopen version history and try again.",
              "请重新打开版本历史后重试。",
            ),
          );
        } else setFallback(true);
      });
    return () => {
      request.current++;
    };
  }, [file.path, file.version, visible, revision, !!edit, saving]);
  const selected = useRef("");
  const pages = useMemo(() => {
    if (!data) return;
    try {
      return officePages(data.content, file.path);
    } catch {
      return;
    }
  }, [data, file.path]);
  const current = pages?.[Math.min(page, pages.length - 1)];
  if (fallback || (data && !current)) return <>{children}</>;
  if (!current || !pages || !data || selected.current !== revision)
    return <p role="status">{tr("Opening document…", "正在打开文档…")}</p>;
  const rich = !fieldsOnly && canPreview(current);
  const active =
    selection && current.rows.some((r) => r.includes(selection))
      ? selection
      : undefined;
  const openEdit = (field: OfficeField) => {
    if (!revision && !saving && field.replace)
      setEdit({ field, draft: field.text, version: data.version });
  };
  const choose = (i: number) => {
    setPage(i);
    setOffset(0);
    setSelection(undefined);
    setQuote("");
  };
  const pageName = sheet
    ? current.title
    : slide
      ? tr("Slide ", "幻灯片 ") + current.title
      : tr("Document", "正文");
  const change = async (restore: boolean) => {
    if (saving || (!restore && !edit?.field.replace)) return;
    setSaving(true);
    try {
      const output = await read(
        restore
          ? { action: "restore", version: data.version, revision }
          : {
              action: "save",
              version: edit!.version,
              content: edit!.field.replace!(edit!.draft),
            },
      );
      selected.current = "";
      setData(output);
      setEdit(undefined);
      setRevision("");
      setQuote("");
      onSaved(output.stamp);
      toast(tr("Saved", "已保存"), false);
    } catch {
      toast(
        tr(
          "Could not save. Copy your edits and reopen the latest file before retrying.",
          "未能保存。请复制修改内容，重新打开最新文件后再试。",
        ),
      );
    } finally {
      setSaving(false);
    }
  };
  const ask = async () => {
    if ((!quote && !active?.text) || !api.services) return;
    try {
      const result = await api.services.call<{ status: string }>(
        "composerDraftEdits",
        "apply",
        {
          text:
            sourcePath +
            " · " +
            pageName +
            "\n\n" +
            (
              quote ||
              (active
                ? (sheet ? active.address + " · " : "") + active.text
                : "")
            )
              .split("\n")
              .map((s) => "> " + s)
              .join("\n") +
            "\n\n",
        },
      );
      if (result.status !== "staged") throw new Error("Draft unavailable");
      setQuote("");
      setSelection(undefined);
      toast(
        tr("Selection added to the message draft.", "已将选区加入输入框。"),
        false,
      );
    } catch {
      toast(
        tr(
          "Open a conversation and select a shorter passage.",
          "请打开会话，选取较短的内容后重试。",
        ),
      );
    }
  };
  const fieldView = (field: OfficeField) => {
    const canEdit = !revision && !saving && !!field.replace;
    const editLabel = tr("Edit ", "编辑 ") + field.address;
    return (
      <div className="office-value" key={field.address}>
        <span>{field.text}</span>
        {canEdit && (
          <Tooltip content={editLabel}>
            <Button
              size="icon"
              variant="quiet"
              aria-label={editLabel}
              onClick={() =>
                setEdit({ field, draft: field.text, version: data.version })
              }
            >
              <Pencil size={14} />
            </Button>
          </Tooltip>
        )}
      </div>
    );
  };
  const blocks: OfficeField[][][] = [];
  if (!sheet)
    for (const row of current.rows) {
      const last = blocks.at(-1);
      if (
        last &&
        row[0]?.table !== undefined &&
        last[0]?.[0]?.table === row[0].table
      )
        last.push(row);
      else blocks.push([row]);
    }
  const tableView = (rows: OfficeField[][], key: number) => (
    <div className="office-table" key={key}>
      <table>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((field, j) => (
                <td key={j}>{fieldView(field)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  const start = Math.min(
    Math.max(0, Math.floor((current.rows.length - 1) / 50) * 50),
    offset,
  );
  const historyLabel = tr("Version history", "版本历史");
  return (
    <section className="office-editor">
      <style>{css}</style>
      <div className="office-actions" data-preview={rich}>
        <div className="office-page-name">
          {pages.length > 1 ? (
            <Menu
              label={pageName}
              triggerContent={pageName}
              size="compact"
              items={pages.map((p, i) => ({
                label: sheet ? p.title : tr("Slide ", "幻灯片 ") + p.title,
                checked: current === p,
                onSelect: () => {
                  choose(i);
                },
              }))}
            />
          ) : (
            <span>{pageName}</span>
          )}
        </div>
        {!rich && sheet && current.rows.length > 50 && (
          <>
            <Tooltip content={tr("Previous", "上一页")}>
              <Button
                size="icon"
                variant="quiet"
                disabled={!start}
                aria-label={tr("Previous", "上一页")}
                onClick={() => setOffset(start - 50)}
              >
                <ChevronLeft />
              </Button>
            </Tooltip>
            <small>
              {start + 1}–{Math.min(start + 50, current.rows.length)}
            </small>
            <Tooltip content={tr("Next", "下一页")}>
              <Button
                size="icon"
                variant="quiet"
                disabled={start + 50 >= current.rows.length}
                aria-label={tr("Next", "下一页")}
                onClick={() => setOffset(start + 50)}
              >
                <ChevronRight />
              </Button>
            </Tooltip>
          </>
        )}
        {canPreview(current) && (
          <>
            <Button
              size="small"
              variant="quiet"
              onClick={() => {
                setFieldsOnly(!fieldsOnly);
                setQuote("");
                setSelection(undefined);
              }}
            >
              {fieldsOnly
                ? tr("Preview", "预览")
                : tr("Edit fields", "编辑内容")}
            </Button>
            {rich && (
              <Menu
                size="compact"
                label={tr("Zoom", "缩放")}
                triggerContent={
                  zoom ? Math.round(zoom * 100) + "%" : tr("Fit", "适应宽度")
                }
                items={[0, 0.5, 0.75, 1, 1.25, 1.5].map((v) => ({
                  label: v ? v * 100 + "%" : tr("Fit", "适应宽度"),
                  checked: v === zoom,
                  onSelect: () => setZoom(v),
                }))}
              />
            )}
            {rich && active?.replace && !revision && (
              <Tooltip content={tr("Edit selection", "编辑选中内容")}>
                <Button
                  size="icon"
                  variant="quiet"
                  aria-label={tr("Edit selection", "编辑选中内容")}
                  onClick={() => openEdit(active)}
                >
                  <Pencil />
                </Button>
              </Tooltip>
            )}
          </>
        )}
        <i />
        {(quote || active?.text) && !revision && api.services && (
          <Tooltip content={tr("Ask AI", "询问 AI")}>
            <Button
              aria-label={tr("Ask AI", "询问 AI")}
              size="small"
              variant="quiet"
              onClick={() => void ask()}
            >
              <MessageSquare />
              <span className="office-ask-label">
                {tr("Ask AI", "询问 AI")}
              </span>
            </Button>
          </Tooltip>
        )}
        {revision ? (
          <>
            <Button
              variant="quiet"
              size="small"
              disabled={saving}
              onClick={() => setRevision("")}
            >
              {tr("Back", "返回")}
            </Button>
            <Button
              size="small"
              disabled={saving}
              onClick={() => void change(true)}
            >
              {tr("Restore this version", "恢复此版本")}
            </Button>
          </>
        ) : (
          <Menu
            label={historyLabel}
            triggerContent={<History size={15} />}
            popupAlign="end"
            size="compact"
            items={
              data.history.length
                ? data.history.map(({ id, time }) => ({
                    label: new Date(time).toLocaleString(locale),
                    onSelect: () => {
                      setQuote("");
                      setRevision(id);
                    },
                  }))
                : [
                    {
                      label: tr("No earlier versions", "暂无历史版本"),
                      disabled: true,
                      onSelect: () => {},
                    },
                  ]
            }
          />
        )}
      </div>
      {sheet && rich && (
        <div className="office-formula">
          <span>{active?.address ?? "A1"}</span>
          <i>ƒx</i>
          <span>{active?.text ?? current.rows[0]?.[0]?.text}</span>
        </div>
      )}
      <div
        className={
          "office-scroll" +
          (rich ? " office-preview" : "") +
          (rich && sheet ? " office-workbook" : "")
        }
        onMouseUp={(e) => {
          const selection = e.currentTarget.ownerDocument.getSelection();
          setQuote(selection?.toString().trim().slice(0, 96000) ?? "");
        }}
      >
        {rich ? (
          <LayoutFallback
            key={current.title}
            fallback={null}
            onError={() => setFieldsOnly(true)}
          >
            <OfficeLayout
              page={current}
              tr={tr}
              zoom={zoom}
              active={active}
              select={setSelection}
              edit={openEdit}
            />
          </LayoutFallback>
        ) : sheet ? (
          tableView(current.rows.slice(start, start + 50), 0)
        ) : (
          <article className={slide ? "office-slide" : ""}>
            {blocks.map((rows, index) =>
              rows[0]![0]!.table !== undefined
                ? tableView(rows, index)
                : fieldView(rows[0]![0]!),
            )}
          </article>
        )}
      </div>
      {pages.length > 1 && (
        <div
          role="group"
          className="office-pages"
          aria-label={
            sheet ? tr("Worksheets", "工作表") : tr("Slides", "幻灯片")
          }
        >
          {pages.map((v, i) => (
            <Button
              key={i}
              size="small"
              variant="quiet"
              aria-pressed={current === v}
              onClick={() => choose(i)}
            >
              {v.title}
            </Button>
          ))}
        </div>
      )}
      {edit && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !saving) setEdit(undefined);
          }}
          title={pageName + " · " + edit.field.address}
          size="compact"
          footer={
            <>
              <Button
                variant="quiet"
                disabled={saving}
                onClick={() => setEdit(undefined)}
              >
                {tr("Cancel", "取消")}
              </Button>
              <Button
                variant="primary"
                disabled={saving || edit.draft === edit.field.text}
                onClick={() => void change(false)}
              >
                {tr("Save", "保存")}
              </Button>
            </>
          }
        >
          <Textarea
            label={tr("Content", "内容")}
            hideLabel
            autoFocus
            rows={sheet ? 2 : 6}
            value={edit.draft}
            onChange={(e) => setEdit({ ...edit, draft: e.target.value })}
            onKeyDown={(e) => {
              if (
                !e.nativeEvent.isComposing &&
                (sheet || e.ctrlKey || e.metaKey) &&
                !e.shiftKey &&
                e.key === "Enter"
              ) {
                e.preventDefault();
                if (edit.draft !== edit.field.text) void change(false);
              }
            }}
          />
        </Dialog>
      )}
    </section>
  );
}
