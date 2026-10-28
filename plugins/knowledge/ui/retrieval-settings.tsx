import React from "react";
import { Button, Dialog, Select } from "@anypal/ui";
import type { KnowledgeController } from "./use-knowledge.ts";

export function RetrievalSettings({
  controller: c,
  open,
  onClose,
}: {
  controller: KnowledgeController;
  open: boolean;
  onClose: () => void;
}) {
  const { data, working, act, run, setNotice } = c;
  return (
    <Dialog
      className="knowledge-settings-dialog"
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
      title="检索设置"
      description={
        data?.libraries.find((item) => item.id === data.libraryId)?.name ?? ""
      }
      footer={
        <Button size="small" onClick={onClose}>
          完成
        </Button>
      }
    >
      {data && (
        <section className="knowledge-vector" aria-label="检索设置">
          <h3>检索方式</h3>
          <Select
            label="检索模式"
            value={data.vector.model || "__lexical__"}
            disabled={working || !data.libraryId}
            options={[
              { value: "__lexical__", label: "关键词检索" },
              ...(data.vector.model &&
              !data.vector.models.some(
                (model) => model.id === data.vector.model,
              )
                ? [{ value: data.vector.model, label: "已选模型不可用" }]
                : []),
              ...data.vector.models.map((model) => ({
                value: model.id,
                label: model.provider + " / " + model.label,
              })),
            ]}
            onValueChange={(value) =>
              void run(async () => {
                await act("setModel", value === "__lexical__" ? "" : value);
              }, "无法切换模型，请检查向量模型配置。")
            }
          />
          <Button
            variant="quiet"
            size="small"
            disabled={working}
            onClick={() =>
              void run(async () => {
                await act("refreshModels");
              }, "无法刷新模型，请稍后重试。")
            }
          >
            刷新模型
          </Button>
          {!data.vector.models.length && (
            <div className="knowledge-vector-empty">
              <span>暂无可用的向量模型</span>
              <Button
                variant="quiet"
                size="small"
                onClick={() =>
                  void c.api
                    .openSettings("host-models-embedding")
                    .catch(() =>
                      setNotice("请前往设置中的向量模型页面进行配置。"),
                    )
                }
              >
                前往配置
              </Button>
            </div>
          )}
          {data.vector.model && (
            <div className="knowledge-vector-status" role="status">
              <span>
                {
                  {
                    pending: "等待索引",
                    indexing: "正在建立索引",
                    ready: "索引已就绪",
                    failed: "索引失败",
                    disabled: "未启用",
                    empty: "无可索引内容",
                  }[data.vector.status]
                }
              </span>
              {data.vector.status === "failed" && (
                <Button
                  variant="quiet"
                  size="small"
                  onClick={() =>
                    void run(async () => {
                      await act("retryFailed");
                    }, "重建索引失败，请检查模型连接。")
                  }
                >
                  重试
                </Button>
              )}
            </div>
          )}
          {data.vector.error && <p>{data.vector.error}</p>}
          {data.selected &&
            data.vector.documentStatus[data.selected.id] === "failed" && (
              <Button
                size="small"
                variant="quiet"
                onClick={() =>
                  void run(async () => {
                    await act("retryDocument", data.selected!.id);
                  }, "重试失败，请检查模型连接。")
                }
              >
                重试当前文档
              </Button>
            )}
          <h3>扫描件识别</h3>
          <Select
            label="扫描件 OCR"
            value={c.ocrMode}
            disabled={working}
            options={[
              { value: "off", label: "不识别扫描件" },
              { value: "local", label: "本地 OCR" },
            ]}
            onValueChange={(value) => {
              c.setOcrMode(value);
              try {
                localStorage.setItem("knowledge-ocr", value);
              } catch {}
            }}
          />
          {c.ocrMode === "local" && (
            <p>首次识别需要下载本地组件，文字识别在本机进行。</p>
          )}
        </section>
      )}
    </Dialog>
  );
}
