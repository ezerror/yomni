import { useState } from "react";
import { Button, Checkbox, Dialog, DialogNotice, Select } from "@yomni/ui";
import { transferPageSize, type TransferView } from "../src/types";

const copy = {
  en: {
    title: "Copy project memories",
    source: "Source project",
    target: "Target project",
    choose: "Choose a project",
    select: "Select memories",
    preview: "Preview copies",
    selected: (count: number) => `${count} selected`,
    previous: "Previous",
    next: "Next",
    empty: "No available facts on this page",
    close: "Close",
    back: "Back to selection",
    confirm: "Confirm copy",
    retry: "Check and retry",
    unavailable: "Select the projects again to continue.",
    preserve: "Source memories stay in their original project.",
    limit: "Select up to 40 facts per copy.",
    statuses: {
      ready: "Ready to copy",
      duplicate: "Identical fact in target",
      copied: "Already copied",
      conflict: "Target copy changed",
      unavailable: "Unavailable",
      pending: "Import pending",
      failed: "Import failed",
    },
    errors: {
      projects:
        "Select two different registered projects. Check project access if either is missing.",
      backend:
        "Check that the connected memory service can read the two projects and allows importing facts.",
      stale: "The selection or connection changed. Preview the items again.",
    },
  },
  zh: {
    title: "复制项目记忆",
    source: "来源项目",
    target: "目标项目",
    choose: "选择项目",
    select: "选择记忆",
    preview: "预览复制",
    selected: (count: number) => `已选 ${count} 条`,
    previous: "上一页",
    next: "下一页",
    empty: "本页没有可复制的事实",
    close: "关闭",
    back: "返回选择",
    confirm: "确认复制",
    retry: "检查并重试",
    unavailable: "请重新选择项目后继续。",
    preserve: "来源记忆会保留在原项目。",
    limit: "每次最多复制 40 条事实。",
    statuses: {
      ready: "可复制",
      duplicate: "目标已有相同事实",
      copied: "已复制",
      conflict: "目标中的副本有改动",
      unavailable: "不可用",
      pending: "待导入",
      failed: "导入失败",
    },
    errors: {
      projects: "请选择两个不同的已登记项目。项目缺失时请检查访问权限。",
      backend: "请检查已连接的记忆服务能否读取两个项目，并允许导入事实。",
      stale: "选择或连接已变更，请重新预览。",
    },
  },
};

export function TransferDialog({
  view,
  locale,
  busy,
  close,
  act,
}: {
  view: TransferView | undefined;
  locale: string;
  busy: boolean;
  close: () => void;
  act: (id: string, value?: string) => Promise<boolean | void>;
}) {
  const t = copy[locale.startsWith("zh") ? "zh" : "en"];
  const [source, setSource] = useState(view?.source ?? "");
  const [target, setTarget] = useState(view?.target ?? "");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const browse = (from: string, to: string, offset = 0) => {
    if (!from || !to || from === to) return;
    void act(
      "transfer-browse",
      JSON.stringify({ source: from, target: to, offset }),
    );
  };
  const preview =
    view?.source === source && view?.target === target
      ? view?.preview
      : undefined;
  const selecting =
    view?.source === source && view?.target === target && !!source && !!target;
  const submit = preview?.rows.some(({ status }) =>
    ["ready", "pending", "failed"].includes(status),
  );
  const retry = preview?.rows.some(
    ({ status }) => status === "pending" || status === "failed",
  );
  const options = (excluded: string) => [
    { value: "", label: t.choose },
    ...(view?.projects ?? [])
      .filter(({ id }) => id !== excluded)
      .map(({ id, name }) => ({ value: id, label: name })),
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={t.title}
      footer={
        <>
          <Button size="small" variant="quiet" disabled={busy} onClick={close}>
            {t.close}
          </Button>
          {preview ? (
            <>
              <Button
                size="small"
                variant="quiet"
                disabled={busy}
                onClick={() => browse(source, target, view?.offset)}
              >
                {t.back}
              </Button>
              <Button
                size="small"
                variant="primary"
                disabled={busy || !submit}
                onClick={() => void act("transfer-commit", preview.id)}
              >
                {retry ? t.retry : t.confirm}
              </Button>
            </>
          ) : (
            <Button
              size="small"
              variant="primary"
              disabled={busy || !selecting || !selected.size}
              onClick={() =>
                void act("transfer-preview", JSON.stringify([...selected]))
              }
            >
              {t.preview}
            </Button>
          )}
        </>
      }
    >
      {!view ? (
        <DialogNotice tone="error">{t.unavailable}</DialogNotice>
      ) : (
        <div className="memory-transfer">
          <div className="memory-transfer-projects">
            <Select
              label={t.source}
              value={source}
              disabled={busy || !!preview}
              options={options(target)}
              onValueChange={(value) => {
                setSource(value);
                setSelected(new Set());
                browse(value, target);
              }}
            />
            <Select
              label={t.target}
              value={target}
              disabled={busy || !!preview}
              options={options(source)}
              onValueChange={(value) => {
                setTarget(value);
                setSelected(new Set());
                browse(source, value);
              }}
            />
          </div>
          {view.error && (
            <DialogNotice tone="error">{t.errors[view.error]}</DialogNotice>
          )}
          {preview ? (
            <>
              <p>{t.preserve}</p>
              {retry && <p>{t.errors.backend}</p>}
              <ul className="memory-transfer-rows">
                {preview.rows.map(({ row, status }) => (
                  <li key={row.id}>
                    <div>
                      {row.text || t.statuses.unavailable}
                      <small>{t.statuses[status]}</small>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            selecting && (
              <>
                {view.rows.length > 0 ? (
                  <ul className="memory-transfer-rows" aria-label={t.select}>
                    {view.rows.map((row) => (
                      <li key={row.id}>
                        <Checkbox
                          label={row.text}
                          checked={selected.has(row.id)}
                          disabled={
                            busy ||
                            (!selected.has(row.id) &&
                              selected.size >= transferPageSize)
                          }
                          onCheckedChange={(checked) =>
                            setSelected((previous) => {
                              const next = new Set(previous);
                              if (checked) next.add(row.id);
                              else next.delete(row.id);
                              return next;
                            })
                          }
                        />
                        <div>
                          {row.text}
                          {row.date && (
                            <small>
                              {new Date(row.date).toLocaleDateString(locale)}
                            </small>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{t.empty}</p>
                )}
                <div className="memory-transfer-paging">
                  <span aria-live="polite">
                    {selected.size === transferPageSize
                      ? t.limit
                      : t.selected(selected.size)}
                  </span>
                  <Button
                    size="small"
                    variant="quiet"
                    disabled={busy || view.offset === 0}
                    onClick={() =>
                      browse(
                        source,
                        target,
                        Math.max(0, view.offset - transferPageSize),
                      )
                    }
                  >
                    {t.previous}
                  </Button>
                  <Button
                    size="small"
                    variant="quiet"
                    disabled={
                      busy || view.offset + transferPageSize >= view.total
                    }
                    onClick={() =>
                      browse(source, target, view.offset + transferPageSize)
                    }
                  >
                    {t.next}
                  </Button>
                </div>
              </>
            )
          )}
        </div>
      )}
    </Dialog>
  );
}
